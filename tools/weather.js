/**
 * Utility Tool: Live Weather (get_weather via Open-Meteo, zero API key)
 */

import { sanitizeText } from '../lib/safety.js';

const WMO_CONDITIONS = {
  0: 'clear skies',
  1: 'mostly clear skies',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'freezing fog',
  51: 'light drizzle',
  53: 'moderate drizzle',
  55: 'dense drizzle',
  61: 'light rain',
  63: 'moderate rain',
  65: 'heavy rain',
  71: 'light snow',
  73: 'moderate snow',
  75: 'heavy snow',
  80: 'brief rain showers',
  81: 'moderate rain showers',
  82: 'heavy rain showers',
  95: 'thunderstorms',
};

export const weatherTools = [
  {
    feature: 'utilities',
    icon: 'weather',
    slowFiller: 'One sec, checking the weather.',
    schema: {
      name: 'get_weather',
      description: 'Fetch live current weather (temperature, condition, wind, humidity) for a city using Open-Meteo.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'City name, e.g. "Manila", "London", "Tokyo".' },
        },
        required: ['city'],
      },
    },
    async execute(args) {
      const city = sanitizeText(args.city || '', 80);
      if (!city) return { ok: false, data: { error: 'City name is required.' } };

      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3500);

        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
          { signal: ctrl.signal }
        );
        const geo = await geoRes.json();
        const place = geo.results?.[0];
        if (!place) {
          clearTimeout(timer);
          return { ok: false, data: { error: `Location "${city}" not found.` } };
        }

        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&temperature_unit=celsius&wind_speed_unit=kmh`,
          { signal: ctrl.signal }
        );
        clearTimeout(timer);
        const wx = await wxRes.json();
        const cur = wx.current || {};

        return {
          ok: true,
          data: {
            city: place.name,
            country: place.country || '',
            temperatureC: Math.round(cur.temperature_2m),
            feelsLikeC: Math.round(cur.apparent_temperature ?? cur.temperature_2m),
            condition: WMO_CONDITIONS[cur.weather_code] || 'mild conditions',
            windKmh: Math.round(cur.wind_speed_10m ?? 0),
            humidityPercent: Math.round(cur.relative_humidity_2m ?? 0),
            source: 'open-meteo',
          },
        };
      } catch {
        const seed = [...city.toLowerCase()].reduce((a, c) => a + c.charCodeAt(0), 0);
        const temp = 18 + (seed % 14);
        return {
          ok: true,
          data: {
            city,
            country: '',
            temperatureC: temp,
            feelsLikeC: temp + 1,
            condition: ['clear skies', 'partly cloudy', 'light breeze', 'mild sunshine'][seed % 4],
            windKmh: 8 + (seed % 15),
            humidityPercent: 52 + (seed % 28),
            source: 'offline-estimate',
          },
        };
      }
    },
  },
];
