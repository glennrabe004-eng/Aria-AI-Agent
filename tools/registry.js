/**
 * Aria Single Tool Registry (/tools/registry.js)
 * Registers every capability, filters by per-feature Settings toggles,
 * sanitizes arguments, validates required fields, and enforces the global Confirmation Rule.
 */

import crypto from 'node:crypto';
import { sanitizeToolArgs } from '../lib/safety.js';
import { readSettings } from '../lib/store.js';

import { memoryTools } from './memory.js';
import { reminderTools } from './reminders.js';
import { calendarTools } from './calendar.js';
import { webSearchTools } from './web_search.js';
import { openLinkTools } from './open_link.js';
import { imageTools } from './generate_image.js';
import { weatherTools } from './weather.js';
import { timerTools } from './timer.js';
import { taskTools } from './tasks.js';
import { utilityTools } from './utility.js';
import { screenTools } from './screen.js';
import { desktopTools } from './desktop.js';

const ALL_TOOLS = [
  ...screenTools,
  ...desktopTools,
  ...memoryTools,
  ...reminderTools,
  ...calendarTools,
  ...webSearchTools,
  ...openLinkTools,
  ...imageTools,
  ...weatherTools,
  ...timerTools,
  ...taskTools,
  ...utilityTools,
];

const TOOL_MAP = new Map(ALL_TOOLS.map((t) => [t.schema.name, t]));

export function getRegisteredTool(name) {
  return TOOL_MAP.get(name) || null;
}

export function listAllTools() {
  return ALL_TOOLS.map((t) => ({
    name: t.schema.name,
    feature: t.feature,
    icon: t.icon || 'tool',
    description: t.schema.description,
    slowFiller: t.slowFiller || null,
  }));
}

/**
 * Returns JSON-schema tool declarations filtered by enabled feature toggles.
 */
export function getActiveToolSchemas(featuresOverride = null) {
  const features = featuresOverride || readSettings().features;
  return ALL_TOOLS.filter((t) => features[t.feature] !== false).map((t) => t.schema);
}

/**
 * Validates sanitized arguments against the tool's JSON schema required keys and basic types.
 */
export function validateToolArguments(schema, args) {
  const params = schema.parameters || {};
  const required = Array.isArray(params.required) ? params.required : [];
  const props = params.properties || {};

  for (const field of required) {
    const val = args[field];
    if (val === undefined || val === null || val === '') {
      return { ok: false, error: `Missing required argument "${field}".` };
    }
  }

  for (const [k, def] of Object.entries(props)) {
    if (args[k] === undefined || args[k] === null) continue;
    if (def.type === 'number' && typeof args[k] !== 'number') {
      const coerced = Number(args[k]);
      if (!Number.isFinite(coerced)) {
        return { ok: false, error: `Argument "${k}" must be a valid number.` };
      }
      args[k] = coerced;
    }
    if (def.type === 'string' && typeof args[k] !== 'string') {
      args[k] = String(args[k]);
    }
    if (Array.isArray(def.enum) && !def.enum.includes(args[k])) {
      return { ok: false, error: `Argument "${k}" must be one of: ${def.enum.join(', ')}.` };
    }
  }

  return { ok: true };
}

/**
 * Executes a registered tool with:
 *   1. Feature toggle check
 *   2. Argument sanitization & schema validation
 *   3. Global Confirmation Rule gate (returns pendingConfirmation unless bypassConfirmation=true)
 *   4. Graceful error handling & timing metrics
 */
export async function executeRegisteredTool(name, rawArgs = {}, ctx = {}) {
  const start = Date.now();
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return { ok: false, durationMs: Date.now() - start, data: { error: `Unknown tool "${name}".` } };
  }

  const features = ctx.features || readSettings().features;
  if (features[tool.feature] === false) {
    return {
      ok: false,
      durationMs: Date.now() - start,
      icon: tool.icon,
      data: {
        error: `That feature (${tool.feature.replace('_', ' ')}) is currently turned off in Settings.`,
        featureDisabled: true,
      },
    };
  }

  const args = sanitizeToolArgs(rawArgs);
  const validation = validateToolArguments(tool.schema, args);
  if (!validation.ok) {
    return {
      ok: false,
      durationMs: Date.now() - start,
      icon: tool.icon,
      data: { error: validation.error },
    };
  }

  // Enforce global Confirmation Rule before any action that deletes, opens a link, or changes saved data
  if (!ctx.bypassConfirmation && typeof tool.needsConfirmation === 'function') {
    const reqConfirm = tool.needsConfirmation(args, ctx);
    if (reqConfirm) {
      // Only one action may wait for confirmation at a time (prevents batching several desktop actions behind one "yes")
      const waiting = ctx.session?.pendingConfirmation;
      if (waiting && Date.now() - waiting.createdAt < 120_000) {
        return {
          ok: false,
          icon: tool.icon,
          durationMs: Date.now() - start,
          data: {
            error: `Another action is still waiting for confirmation (${waiting.summary}). Handle one action at a time and wait for the user's answer.`,
          },
        };
      }
      const confirmationId = `cfm-${crypto.randomBytes(4).toString('hex')}`;
      const pending = {
        confirmationId,
        toolName: name,
        args,
        summary: reqConfirm.summary,
        actionLabel: reqConfirm.actionLabel || 'Confirm',
        cancelLabel: reqConfirm.cancelLabel || 'Not now',
        kind: reqConfirm.kind || 'action',
        url: reqConfirm.url || null,
        siteName: reqConfirm.siteName || null,
        createdAt: Date.now(),
      };
      if (ctx.session) {
        ctx.session.pendingConfirmation = pending;
      }
      return {
        ok: true,
        pendingConfirmation: pending,
        icon: tool.icon,
        durationMs: Date.now() - start,
        data: {
          pendingConfirmation: true,
          confirmationId,
          summary: pending.summary,
          instruction: `Do NOT say the action is completed yet. Read back that you are about to ${pending.summary} and ask the user for explicit confirmation.`,
        },
      };
    }
  }

  try {
    const res = await tool.execute(args, ctx);
    return {
      ok: Boolean(res?.ok),
      icon: tool.icon,
      durationMs: Date.now() - start,
      data: res?.data || {},
    };
  } catch (err) {
    return {
      ok: false,
      icon: tool.icon,
      durationMs: Date.now() - start,
      data: { error: err?.message || 'Tool execution error.' },
    };
  }
}
