/**
 * Phase 1 Tool: Image Generation (generate_image)
 * Supports OpenAI Images API (OPENAI_API_KEY) and Google Gemini Image Generation (GEMINI_API_KEY)
 * via built-in fetch, automatically choosing whichever key exists.
 * Validates prompt length and refuses CSAM, real-person deepfakes, and graphic violence.
 */

import { sanitizeText, validateImagePrompt } from '../lib/safety.js';

const SIZE_MAP = {
  square: { openai: '1024x1024', aspect: '1:1', label: '1024×1024' },
  '1024x1024': { openai: '1024x1024', aspect: '1:1', label: '1024×1024' },
  landscape: { openai: '1536x1024', aspect: '16:9', label: '1536×1024' },
  wide: { openai: '1536x1024', aspect: '16:9', label: '1536×1024' },
  '1536x1024': { openai: '1536x1024', aspect: '16:9', label: '1536×1024' },
  portrait: { openai: '1024x1536', aspect: '9:16', label: '1024×1536' },
  tall: { openai: '1024x1536', aspect: '9:16', label: '1024×1536' },
  '1024x1536': { openai: '1024x1536', aspect: '9:16', label: '1024×1536' },
};

const ALLOWED_STYLES = [
  'photorealistic',
  'cinematic',
  'digital art',
  'watercolor',
  'oil painting',
  'anime',
  'minimalist',
  'cyberpunk',
  'sketch',
  '3d render',
  'surreal',
  'studio',
];

async function fetchWithTimeout(url, options = {}, timeoutMs = 45_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeImageRequest({ prompt, style, size } = {}) {
  const check = validateImagePrompt(prompt);
  if (!check.ok) {
    return { ok: false, error: check.reason };
  }
  const cleanStyle = sanitizeText(style || '', 48);
  const sizeKey = sanitizeText(size || 'square', 24).toLowerCase();
  const sizeInfo = SIZE_MAP[sizeKey] || SIZE_MAP.square;

  const fullPrompt = cleanStyle
    ? `${check.prompt}. Style: ${cleanStyle}.`
    : check.prompt;

  return {
    ok: true,
    prompt: check.prompt,
    fullPrompt,
    style: cleanStyle || 'studio',
    size: sizeInfo,
    allowedStyles: ALLOWED_STYLES,
  };
}

/**
 * Generates an image via OpenAI Images API (/v1/images/generations).
 * Tries configured model / current GPT Image models, returning base64 PNG data URI.
 */
async function generateWithOpenAI({ fullPrompt, size, apiKey, preferredModel }) {
  const models = Array.from(
    new Set([preferredModel, 'gpt-image-2.6', 'gpt-image-2.5-flare', 'gpt-image-1.5', 'gpt-image-1', 'dall-e-3'].filter(Boolean))
  );

  let lastErr = 'OpenAI image generation failed.';
  for (const model of models) {
    const isDalle = model.startsWith('dall-e');
    const body = {
      model,
      prompt: fullPrompt,
      n: 1,
      size: isDalle && size.openai === '1536x1024'
        ? '1792x1024'
        : isDalle && size.openai === '1024x1536'
          ? '1024x1792'
          : size.openai,
    };
    if (isDalle) {
      body.response_format = 'b64_json';
    }

    const res = await fetchWithTimeout('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      let detail = `status ${res.status}`;
      try {
        const j = await res.json();
        if (j.error?.message) detail = j.error.message;
      } catch {
        // ignore
      }
      lastErr = `OpenAI Images (${model}): ${detail}`;
      // Retry next model only if model unavailable/not found
      if (res.status === 404 || res.status === 400 || detail.toLowerCase().includes('model')) {
        continue;
      }
      throw new Error(lastErr);
    }

    const json = await res.json();
    const first = json.data?.[0];
    if (first?.b64_json) {
      return {
        provider: 'openai',
        model,
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${first.b64_json}`,
      };
    }
    if (first?.url) {
      const imgRes = await fetchWithTimeout(first.url, {}, 15_000);
      if (imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        const mime = imgRes.headers.get('content-type') || 'image/png';
        return {
          provider: 'openai',
          model,
          mimeType: mime,
          dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        };
      }
    }
    throw new Error('OpenAI returned an empty image payload.');
  }
  throw new Error(lastErr);
}

/**
 * Generates an image via Google Gemini API (native generateContent with responseModalities: ["IMAGE"]).
 */
async function generateWithGemini({ fullPrompt, size, apiKey, preferredModel }) {
  const candidates = Array.from(
    new Set(
      [
        preferredModel,
        'gemini-3.1-flash-image-preview',
        'gemini-3.1-flash-image',
        'gemini-2.5-flash-image',
        'gemini-2.5-flash-image-preview',
      ].filter(Boolean)
    )
  );

  // Discover live image-capable Gemini models if initial list misses
  let triedDiscover = false;
  let lastErr = 'Gemini image generation failed.';

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const promptWithAspect = `${fullPrompt} Aspect ratio: ${size.aspect}.`;
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptWithAspect }] }],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
        },
      }),
    });

    if (!res.ok) {
      let detail = `status ${res.status}`;
      try {
        const j = await res.json();
        if (j.error?.message) detail = j.error.message;
      } catch {
        // ignore
      }
      lastErr = `Gemini Images (${model}): ${detail}`;

      // Quota is per key, so trying other Gemini models is pointless. Stop and let the next provider try.
      if (res.status === 429) {
        geminiImageBlockedUntil = Date.now() + GEMINI_BLOCK_MS;
        throw new Error(lastErr);
      }

      if (!triedDiscover && (res.status === 404 || res.status === 400 || res.status === 503)) {
        triedDiscover = true;
        try {
          const listRes = await fetchWithTimeout(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
            { headers: { 'x-goog-api-key': apiKey } },
            8000
          );
          if (listRes.ok) {
            const listJson = await listRes.json();
            for (const m of listJson.models || []) {
              const name = String(m.name || '').replace(/^models\//, '');
              if (name.includes('image') && !name.includes('imagen') && !candidates.includes(name)) {
                candidates.push(name);
              }
            }
          }
        } catch {
          // ignore discovery error
        }
      }
      if (res.status === 404 || res.status === 400 || res.status === 503) {
        continue;
      }
      throw new Error(lastErr);
    }

    const json = await res.json();
    const parts = json.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find((p) => p.inlineData?.data || p.inline_data?.data);
    const inline = imgPart?.inlineData || imgPart?.inline_data;
    if (inline?.data) {
      const mimeType = inline.mimeType || inline.mime_type || 'image/png';
      return {
        provider: 'gemini',
        model,
        mimeType,
        dataUrl: `data:${mimeType};base64,${inline.data}`,
      };
    }
    lastErr = `Gemini (${model}) responded without image bytes.`;
  }

  throw new Error(lastErr);
}

/**
 * Free, keyless fallback (Pollinations.ai, FLUX). Used last, so images still work when the paid
 * providers are missing or out of quota. The prompt is sent to image.pollinations.ai.
 * Disable with IMAGE_FALLBACK=off in .env.
 */
const POLLINATIONS_DIMS = {
  '1:1': { w: 768, h: 768 },
  '16:9': { w: 1024, h: 576 },
  '9:16': { w: 576, h: 1024 },
};

// Gemini image models have zero quota on free-tier keys. Once we see that, stop paying the round trip
// on every request and go straight to the fast fallback for a while.
let geminiImageBlockedUntil = 0;
const GEMINI_BLOCK_MS = 30 * 60 * 1000;

export function buildPollinationsUrl(prompt, size, model = 'flux', seed = Math.floor(Math.random() * 1_000_000)) {
  const d = POLLINATIONS_DIMS[size?.aspect] || POLLINATIONS_DIMS['1:1'];
  const q = new URLSearchParams({
    width: String(d.w),
    height: String(d.h),
    model,
    nologo: 'true',
    private: 'true',
    seed: String(seed),
  });
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${q.toString()}`;
}

export const POLLINATIONS_RETRY_CAP_SECONDS = 50;

async function generateWithPollinations({ fullPrompt, size }) {
  // The free tier allows about 1 image per 45 seconds per IP. If told to wait a short while, wait once and retry.
  let lastErr = 'The free image service is unavailable.';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchWithTimeout(buildPollinationsUrl(fullPrompt, size, 'flux'), {}, 75_000);
      const type = res.headers.get('content-type') || '';
      if (!res.ok || !type.startsWith('image/')) {
        let body = '';
        try {
          body = (await res.text()).slice(0, 400);
        } catch {
          // ignore
        }
        lastErr = `Pollinations: status ${res.status} ${body}`;
        const wait = body.match(/retry after (\d+)s/i);
        if (attempt === 0 && wait && Number(wait[1]) <= POLLINATIONS_RETRY_CAP_SECONDS) {
          await new Promise((r) => setTimeout(r, (Number(wait[1]) + 1) * 1000));
          continue;
        }
        break;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 500 || buf.length > 12 * 1024 * 1024) {
        lastErr = 'Pollinations: unexpected image size';
        break;
      }
      const mime = type.split(';')[0];
      return {
        provider: 'pollinations',
        model: 'pollinations-flux',
        mimeType: mime,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      };
    } catch (err) {
      lastErr = `Pollinations: ${err?.name === 'AbortError' ? 'timed out' : err?.message || 'failed'}`;
      break;
    }
  }
  throw new Error(lastErr);
}

export function friendlyImageError(message) {
  const m = String(message || '');
  if (/free_limit|free limit/i.test(m)) {
    return 'The free image service only allows one picture every forty five seconds. Give me a moment and ask again.';
  }
  if (/quota|billing|rate.?limit|429|exceeded/i.test(m)) {
    return "I can't make images right now because the image service hit its usage limit. Enable billing on your Gemini key, or try again later.";
  }
  if (/timed out|abort/i.test(m)) return 'The image took too long to make. Please try again.';
  return "Sorry, I couldn't generate that image right now.";
}

/**
 * Unified image generation entry point used by both POST /api/image and the generate_image tool.
 */
export async function generateImageViaProvider({ prompt, style, size, config }) {
  const norm = normalizeImageRequest({ prompt, style, size });
  if (!norm.ok) {
    return { ok: false, status: 400, error: norm.error };
  }

  const openaiKey = config?.openaiKey || '';
  const geminiKey = config?.geminiKey || '';
  const pref = String(config?.imageProvider || '').toLowerCase();

  const providers = [];
  if (pref === 'openai' && openaiKey) providers.push('openai');
  if (pref === 'gemini' && geminiKey) providers.push('gemini');
  if (geminiKey && !providers.includes('gemini')) providers.push('gemini');
  if (openaiKey && !providers.includes('openai')) providers.push('openai');
  if (config?.imageFallback !== false) providers.push('pollinations');
  // A Gemini key known to have no image quota goes last, so the fast fallback is tried first
  if (providers.includes('gemini') && Date.now() < geminiImageBlockedUntil && providers.length > 1) {
    providers.splice(providers.indexOf('gemini'), 1);
    providers.push('gemini');
  }

  if (providers.length === 0) {
    return {
      ok: false,
      status: 503,
      error: 'Add an OPENAI_API_KEY or GEMINI_API_KEY in your .env file to generate images.',
    };
  }

  let lastError = 'Image generation is temporarily unavailable.';
  for (const p of providers) {
    try {
      const out =
        p === 'pollinations'
          ? await generateWithPollinations({ fullPrompt: norm.fullPrompt, size: norm.size })
          : p === 'openai'
            ? await generateWithOpenAI({
                fullPrompt: norm.fullPrompt,
                size: norm.size,
                apiKey: openaiKey,
                preferredModel: config?.openaiImageModel,
              })
            : await generateWithGemini({
                fullPrompt: norm.fullPrompt,
                size: norm.size,
                apiKey: geminiKey,
                preferredModel: config?.geminiImageModel,
              });

      return {
        ok: true,
        status: 200,
        data: {
          prompt: norm.prompt,
          style: norm.style,
          size: norm.size.label,
          aspect: norm.size.aspect,
          provider: out.provider,
          model: out.model,
          mimeType: out.mimeType,
          dataUrl: out.dataUrl,
          createdAt: new Date().toISOString(),
        },
      };
    } catch (err) {
      lastError = err.message || lastError;
    }
  }

  return { ok: false, status: 502, error: friendlyImageError(lastError), detail: lastError };
}

export const imageTools = [
  {
    feature: 'image_generation',
    icon: 'image',
    slowFiller: 'Sure, creating that now.',
    schema: {
      name: 'generate_image',
      description:
        'Generate an original image from a visual description using OpenAI or Gemini image generation. After it finishes, say only a brief line like "Here you go, want a different style?" without reading the prompt back.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Clear visual description of the image to create (3 to 1000 characters).',
          },
          style: {
            type: 'string',
            description: 'Optional art style: photorealistic, cinematic, watercolor, cyberpunk, anime, minimalist, oil painting, 3d render.',
          },
          size: {
            type: 'string',
            enum: ['square', 'landscape', 'portrait'],
            description: 'Aspect ratio: square (1:1), landscape (16:9), or portrait (9:16).',
          },
        },
        required: ['prompt'],
      },
    },
    async execute(args, ctx) {
      const result = await generateImageViaProvider({
        prompt: args.prompt,
        style: args.style,
        size: args.size,
        config: ctx?.config,
      });
      if (!result.ok) {
        return { ok: false, data: { error: result.error } };
      }
      return {
        ok: true,
        data: {
          ...result.data,
          spokenHint: 'Say only "Here you go, want a different style?" without reading the prompt back.',
        },
      };
    },
  },
];
