const fs = require('fs');
const path = require('path');

const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
const GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12000;
const MAX_WEATHER_CACHE = 64;
const MAX_GEOCODE_CACHE = 128;

const weatherCache = new Map();
const geocodeCache = new Map();

function setBoundedCache(map, key, entry, maxSize, ttlMs, now = Date.now()) {
  if (map.has(key)) map.delete(key);
  map.set(key, entry);
  if (map.size > maxSize) {
    for (const [k, v] of map.entries()) {
      if (now - v.ts >= ttlMs) {
        map.delete(k);
      } else if (map.size <= maxSize) {
        break;
      }
    }
    while (map.size > maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
}

const SKYCON_MAP = {
  CLEAR_DAY: { fxKind: 'clear_day', label: '晴' },
  CLEAR_NIGHT: { fxKind: 'clear_night', label: '晴夜' },
  PARTLY_CLOUDY_DAY: { fxKind: 'cloudy', label: '多云' },
  PARTLY_CLOUDY_NIGHT: { fxKind: 'cloudy', label: '多云' },
  CLOUDY: { fxKind: 'cloudy', label: '阴' },
  LIGHT_HAZE: { fxKind: 'fog', label: '霾' },
  MODERATE_HAZE: { fxKind: 'fog', label: '霾' },
  HEAVY_HAZE: { fxKind: 'fog', label: '霾' },
  LIGHT_RAIN: { fxKind: 'rain', label: '小雨' },
  MODERATE_RAIN: { fxKind: 'rain', label: '中雨' },
  HEAVY_RAIN: { fxKind: 'rain', label: '大雨' },
  STORM_RAIN: { fxKind: 'storm', label: '暴雨' },
  FOG: { fxKind: 'fog', label: '雾' },
  LIGHT_SNOW: { fxKind: 'snow', label: '小雪' },
  MODERATE_SNOW: { fxKind: 'snow', label: '中雪' },
  HEAVY_SNOW: { fxKind: 'snow', label: '大雪' },
  STORM_SNOW: { fxKind: 'snow', label: '大雪' },
  DUST: { fxKind: 'fog', label: '霾' },
  SAND: { fxKind: 'fog', label: '霾' },
  WIND: { fxKind: 'wind', label: '大风' },
};

function readKeyFromEnvFile(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return '';
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = trimmed.match(/^CAIYUN_API_KEY\s*=\s*(.+)$/);
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, '').trim();
      }
    }
  } catch {
    // ignore read errors
  }
  return '';
}

function getCaiyunApiKey() {
  if (process.env.CAIYUN_API_KEY && process.env.CAIYUN_API_KEY.trim()) {
    return process.env.CAIYUN_API_KEY.trim();
  }
  const candidates = [
    path.join(__dirname, '..', '.env'),
    path.join(process.cwd(), '.env'),
  ];
  for (const envPath of candidates) {
    const val = readKeyFromEnvFile(envPath);
    if (val) return val;
  }
  return '';
}

function normalizeSkyconToFx(skycon) {
  const key = String(skycon || '').trim().toUpperCase();
  if (SKYCON_MAP[key]) return { ...SKYCON_MAP[key] };
  if (key.includes('STORM_RAIN')) return { fxKind: 'storm', label: '暴雨' };
  if (key.includes('RAIN')) return { fxKind: 'rain', label: '小雨' };
  if (key.includes('SNOW')) return { fxKind: 'snow', label: '小雪' };
  if (key.includes('FOG')) return { fxKind: 'fog', label: '雾' };
  if (key.includes('HAZE') || key.includes('DUST') || key.includes('SAND')) {
    return { fxKind: 'fog', label: '霾' };
  }
  if (key.includes('WIND')) return { fxKind: 'wind', label: '大风' };
  if (key.includes('CLEAR_NIGHT')) return { fxKind: 'clear_night', label: '晴夜' };
  if (key.includes('CLEAR')) return { fxKind: 'clear_day', label: '晴' };
  return { fxKind: 'cloudy', label: '多云' };
}

const FETCH_RETRY_DELAY_MS = 300;

function isTransientFetchError(err) {
  if (!err) return false;
  if (typeof err.status === 'number') {
    return err.status >= 500 || err.status === 429;
  }
  return true;
}

function createAbortError(reason) {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason ? reason : 'The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function waitWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal.reason));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchJson(url, maxRetries = 1, { signal: externalSignal = null } = {}) {
  const retries =
    typeof maxRetries === 'object' && maxRetries !== null
      ? Math.max(0, Number(maxRetries.maxRetries ?? 1))
      : Math.max(0, Number(maxRetries ?? 1));
  const extSignal =
    typeof maxRetries === 'object' && maxRetries !== null && maxRetries.signal
      ? maxRetries.signal
      : externalSignal;

  if (extSignal?.aborted) {
    throw createAbortError(extSignal.reason);
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (extSignal?.aborted) {
      throw createAbortError(extSignal.reason);
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(extSignal.reason);
    if (extSignal) {
      extSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ChrisFM/1.0',
        },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`HTTP ${res.status}${body ? `: ${body.slice(0, 140)}` : ''}`);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (extSignal?.aborted) {
        throw createAbortError(extSignal.reason);
      }
      if (attempt < retries && isTransientFetchError(err)) {
        await waitWithSignal(FETCH_RETRY_DELAY_MS, extSignal);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (extSignal) {
        extSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
  throw lastErr;
}

async function queryOpenMeteoGeocode(q, { signal = null } = {}) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=zh&format=json`;
  const data = await fetchJson(url, 1, { signal });
  return Array.isArray(data?.results) ? data.results : [];
}

function pickBestGeocodeHit(results, query) {
  if (!results.length) return null;
  const hasCjk = /[\u4e00-\u9fff]/.test(query);
  const scored = results.map((r, idx) => {
    let score = Math.max(0, 10 - idx);
    const pop = Number(r.population) || 0;
    if (pop > 0) score += Math.min(20, Math.log10(pop + 1) * 2.5);
    if (r.name === query) score += 8;
    if (hasCjk && ['CN', 'HK', 'TW', 'MO'].includes(r.country_code)) score += 15;
    if (r.feature_code && /^PPL[AC]?$/.test(r.feature_code)) score += 4;
    return { r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].r;
}

async function geocodeCity(cityName, { signal = null } = {}) {
  const q = String(cityName || '').trim();
  if (!q) throw new Error('请输入城市名称');

  const cacheKey = q.toLowerCase();
  const cached = geocodeCache.get(cacheKey);
  if (cached) {
    if (Date.now() - cached.ts < GEOCODE_CACHE_TTL_MS) {
      geocodeCache.delete(cacheKey);
      geocodeCache.set(cacheKey, cached);
      return { ...cached.data };
    }
    geocodeCache.delete(cacheKey);
  }

  let results = await queryOpenMeteoGeocode(q, { signal });
  const stripped = q.replace(/[市区县]+$/, '').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(q);

  // Open-Meteo often misses Chinese suffixes like "北京市"/"杭州市" or maps "上海市" to a US hamlet.
  const firstHit = pickBestGeocodeHit(results, q);
  const looksSuspicious =
    firstHit &&
    hasCjk &&
    stripped &&
    stripped !== q &&
    (!['CN', 'HK', 'TW', 'MO'].includes(firstHit.country_code) || !(Number(firstHit.population) > 0));

  if ((!results.length || looksSuspicious) && stripped && stripped !== q) {
    const retryResults = await queryOpenMeteoGeocode(stripped, { signal });
    if (retryResults.length) {
      results = looksSuspicious ? [...retryResults, ...results] : retryResults;
    }
  }

  const best = pickBestGeocodeHit(results, stripped && stripped !== q ? stripped : q);
  if (!best) {
    throw new Error(`未找到城市：${q}`);
  }

  const data = {
    city: best.name || stripped || q,
    admin1: best.admin1 || '',
    country: best.country || '',
    lat: Number(best.latitude),
    lon: Number(best.longitude),
  };

  setBoundedCache(geocodeCache, cacheKey, { ts: Date.now(), data }, MAX_GEOCODE_CACHE, GEOCODE_CACHE_TTL_MS);
  return { ...data };
}

function round1(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 10) / 10;
}

function isRainSkycon(skycon) {
  return /RAIN/i.test(String(skycon || ''));
}

function isSnowSkycon(skycon) {
  return /SNOW/i.test(String(skycon || ''));
}

function isPrecipSkycon(skycon) {
  return isRainSkycon(skycon) || isSnowSkycon(skycon);
}

function extractHHMM(datetimeStr) {
  const match = String(datetimeStr || '').match(/T(\d{2}:\d{2})/);
  return match ? match[1] : '';
}

function computeHoursAhead(entryDatetime, idx, firstEntryMs, nowMs) {
  const t = Date.parse(entryDatetime);
  if (Number.isFinite(t)) {
    const useNow =
      Number.isFinite(nowMs) &&
      (!Number.isFinite(firstEntryMs) || Math.abs(nowMs - firstEntryMs) <= 90 * 60 * 1000);
    const base = useNow ? nowMs : firstEntryMs;
    if (Number.isFinite(base)) {
      const diffHours = Math.round((t - base) / (60 * 60 * 1000));
      return Math.max(1, diffHours);
    }
  }
  return Math.max(1, idx);
}

function computeHourlyRainHint(result, realtimeSkycon, nowMs = Date.now()) {
  const hourlySkycons = Array.isArray(result?.hourly?.skycon) ? result.hourly.skycon : [];
  const hourlyPrecip = Array.isArray(result?.hourly?.precipitation) ? result.hourly.precipitation : [];
  const firstEntryMs = hourlySkycons[0]?.datetime ? Date.parse(hourlySkycons[0].datetime) : NaN;
  const localPrecipIntensity = Number(result?.realtime?.precipitation?.local?.intensity) || 0;

  const currentlyRaining = isRainSkycon(realtimeSkycon) || (!isSnowSkycon(realtimeSkycon) && localPrecipIntensity >= 0.08);
  const currentlySnowing = isSnowSkycon(realtimeSkycon);

  if (currentlyRaining) {
    for (let i = 1; i < hourlySkycons.length; i++) {
      const entry = hourlySkycons[i];
      const precipVal = Number(hourlyPrecip[i]?.value ?? 0);
      if (!isRainSkycon(entry?.value) && precipVal < 0.08) {
        const hoursAhead = computeHoursAhead(entry?.datetime, i, firstEntryMs, nowMs);
        const hhmm = extractHHMM(entry?.datetime);
        return hhmm
          ? `预计约 ${hoursAhead} 小时后（${hhmm} 前后）雨停`
          : `预计约 ${hoursAhead} 小时后雨停`;
      }
    }
  } else if (currentlySnowing) {
    for (let i = 1; i < hourlySkycons.length; i++) {
      const entry = hourlySkycons[i];
      if (!isSnowSkycon(entry?.value)) {
        const hoursAhead = computeHoursAhead(entry?.datetime, i, firstEntryMs, nowMs);
        const hhmm = extractHHMM(entry?.datetime);
        return hhmm
          ? `预计约 ${hoursAhead} 小时后（${hhmm} 前后）雪停`
          : `预计约 ${hoursAhead} 小时后雪停`;
      }
    }
  } else {
    for (let i = 1; i < hourlySkycons.length; i++) {
      const entry = hourlySkycons[i];
      const precipVal = Number(hourlyPrecip[i]?.value ?? 0);
      if (isPrecipSkycon(entry?.value) || precipVal >= 0.15) {
        const targetSkycon = isPrecipSkycon(entry?.value) ? entry.value : 'LIGHT_RAIN';
        const nextLabel = normalizeSkyconToFx(targetSkycon).label;
        const hoursAhead = computeHoursAhead(entry?.datetime, i, firstEntryMs, nowMs);
        const hhmm = extractHHMM(entry?.datetime);
        return hhmm
          ? `预计约 ${hoursAhead} 小时后（${hhmm} 前后）转${nextLabel}`
          : `预计约 ${hoursAhead} 小时后转${nextLabel}`;
      }
    }
  }

  return (
    String(result?.minutely?.description || '').trim() ||
    String(result?.forecast_keypoint || '').trim() ||
    String(result?.hourly?.description || '').trim() ||
    ''
  );
}

function buildRadioBrief(w) {
  const parts = [];
  if (w.city) parts.push(`当前位置：${w.city}`);

  const realBits = [];
  if (w.skyconLabel) realBits.push(`实况${w.skyconLabel}`);
  if (w.temperature !== null && w.temperature !== undefined) {
    const tempStr =
      w.apparentTemperature !== null && w.apparentTemperature !== undefined
        ? `${w.temperature}°C（体感 ${w.apparentTemperature}°C）`
        : `${w.temperature}°C`;
    realBits.push(tempStr);
  }
  if (w.humidity !== null && w.humidity !== undefined) {
    realBits.push(`湿度 ${w.humidity}%`);
  }
  if (w.aqiLabel) {
    realBits.push(`空气${w.aqiLabel}`);
  }
  if (realBits.length) parts.push(realBits.join('，'));

  if (w.sunset) {
    parts.push(`今日日落 ${w.sunset}`);
  } else if (w.sunrise) {
    parts.push(`今日日出 ${w.sunrise}`);
  }

  const forecastBits = [];
  const cleanKeypoint = String(w.forecastKeypoint || '').trim().replace(/[。！!]+$/, '');
  const cleanHint = String(w.hourlyRainHint || '').trim().replace(/[。！!]+$/, '');
  if (cleanKeypoint) forecastBits.push(cleanKeypoint);
  if (cleanHint && cleanHint !== cleanKeypoint && !cleanKeypoint.includes(cleanHint)) {
    forecastBits.push(cleanHint);
  }
  if (forecastBits.length) {
    parts.push(`预报：${forecastBits.join('，')}`);
  }

  return `${parts.join('；')}。`;
}

async function getWeather(options = {}) {
  const opts = typeof options === 'string' ? { city: options } : options || {};
  let city = String(opts.city || '').trim();
  let lat = opts.lat !== undefined && opts.lat !== null && opts.lat !== '' ? Number(opts.lat) : NaN;
  let lon = opts.lon !== undefined && opts.lon !== null && opts.lon !== '' ? Number(opts.lon) : NaN;
  const forceRefresh = Boolean(opts.forceRefresh);
  const signal = opts.signal || null;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    if (!city) throw new Error('请提供城市名称或经纬度坐标');
    const geo = await geocodeCity(city, { signal });
    city = geo.city || city;
    lat = geo.lat;
    lon = geo.lon;
  }

  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const cached = weatherCache.get(cacheKey);
  if (!forceRefresh && cached) {
    if (Date.now() - cached.ts < WEATHER_CACHE_TTL_MS) {
      weatherCache.delete(cacheKey);
      weatherCache.set(cacheKey, cached);
      const hit = { ...cached.data };
      if (city && !hit.city) {
        hit.city = city;
        hit.radioBrief = buildRadioBrief(hit);
      }
      return hit;
    }
    weatherCache.delete(cacheKey);
  }

  const apiKey = getCaiyunApiKey();
  if (!apiKey) {
    throw new Error('缺少彩云天气 CAIYUN_API_KEY，请在 .env 中配置');
  }

  const url = `https://api.caiyunapp.com/v2.6/${encodeURIComponent(apiKey)}/${lon},${lat}/weather?dailysteps=2&hourlysteps=12&alert=true`;
  const payload = await fetchJson(url, 1, { signal });

  if (payload?.status !== 'ok' || !payload?.result?.realtime) {
    throw new Error(`彩云天气返回异常：${payload?.error || payload?.status || 'unknown'}`);
  }

  const result = payload.result;
  const realtime = result.realtime;
  const skycon = String(realtime.skycon || 'CLOUDY').trim();
  const normalized = normalizeSkyconToFx(skycon);

  const rawHumidity = Number(realtime.humidity);
  const humidity = Number.isFinite(rawHumidity)
    ? rawHumidity <= 1
      ? Math.round(rawHumidity * 100)
      : Math.round(rawHumidity)
    : null;

  const temperature = round1(realtime.temperature);
  const apparentTemperature = round1(realtime.apparent_temperature);
  const windSpeed = round1(realtime.wind?.speed);
  const aqiLabel = String(realtime.air_quality?.description?.chn || '').trim();

  const astro0 = result.daily?.astro?.[0] || {};
  const sunrise = String(astro0.sunrise?.time || '').trim();
  const sunset = String(astro0.sunset?.time || '').trim();

  const forecastKeypoint =
    String(result.forecast_keypoint || '').trim() ||
    String(result.hourly?.description || '').trim() ||
    '';

  const hourlyRainHint = computeHourlyRainHint(result, skycon);

  const weather = {
    city,
    lat,
    lon,
    skycon,
    skyconLabel: normalized.label,
    fxKind: normalized.fxKind,
    temperature,
    apparentTemperature,
    humidity,
    windSpeed,
    aqiLabel,
    forecastKeypoint,
    hourlyRainHint,
    sunrise,
    sunset,
    radioBrief: '',
    fetchedAt: Date.now(),
  };
  weather.radioBrief = buildRadioBrief(weather);

  setBoundedCache(
    weatherCache,
    cacheKey,
    { ts: weather.fetchedAt, data: weather },
    MAX_WEATHER_CACHE,
    WEATHER_CACHE_TTL_MS,
    weather.fetchedAt
  );
  return { ...weather };
}

module.exports = {
  WEATHER_CACHE_TTL_MS,
  MAX_WEATHER_CACHE,
  MAX_GEOCODE_CACHE,
  geocodeCity,
  getWeather,
  normalizeSkyconToFx,
  computeHourlyRainHint,
};
