/**
 * Phase 2 Tools: Screen vision (look_at_screen) and visual clicking (click_on_screen).
 * Every call asks for explicit confirmation first, because the screenshot is sent to the AI provider
 * (look_at_screen) or because it controls the mouse (click_on_screen).
 */

import { sanitizeText } from '../lib/safety.js';
import { IS_WINDOWS, captureScreen, clickAt, pointToScreenPixels } from '../lib/desktop.js';
import {
  askVision,
  buildDescribePrompt,
  buildLocatePrompt,
  hasVisionProvider,
  parseLocateResponse,
  toSpokenText,
} from '../lib/vision.js';

function platformError() {
  return { ok: false, data: { error: 'Seeing and controlling the desktop currently works on Windows only.' } };
}

export const screenTools = [
  {
    feature: 'screen_vision',
    icon: 'screen',
    schema: {
      name: 'look_at_screen',
      description:
        'Take one screenshot of the user desktop and describe it or answer a question about it (read an error, explain what is open, summarize a page). Requires explicit confirmation because the screenshot is sent to the AI provider. The screenshot is never stored.',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'What to look for or answer about the screen. Optional. Example: "what error is showing?"',
          },
        },
      },
    },
    needsConfirmation(args) {
      const q = sanitizeText(args.question || '', 120);
      return {
        summary: q
          ? `take a screenshot of your desktop and look for: ${q}. It is only sent to the AI for this answer and never saved`
          : 'take a screenshot of your desktop and describe it. It is only sent to the AI for this answer and never saved',
        actionLabel: 'Look',
        cancelLabel: 'Not now',
        kind: 'screen_vision',
      };
    },
    async execute(args, ctx) {
      if (!IS_WINDOWS) return platformError();
      const config = ctx?.config || {};
      if (!hasVisionProvider(config)) {
        return { ok: false, data: { error: 'I need a Gemini or OpenAI key in the env file to see your screen.' } };
      }
      const question = sanitizeText(args.question || '', 300);
      const shot = await captureScreen();
      const answer = await askVision({
        config,
        jpegBase64: shot.jpegBase64,
        mime: shot.mime,
        prompt: buildDescribePrompt(question),
      });
      shot.jpegBase64 = ''; // drop the screenshot immediately
      const spoken = toSpokenText(answer);
      return { ok: true, data: { spoken, description: spoken } };
    },
  },
  {
    feature: 'desktop_control',
    icon: 'cursor',
    schema: {
      name: 'click_on_screen',
      description:
        'Find a visible item on the desktop (a button, icon, tab, link or field) and click it with the mouse. Describe the item by what it looks like or says. Requires explicit confirmation first.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'What to click, described plainly. Example: "the Save button" or "the Chrome icon on the taskbar".',
          },
          button: { type: 'string', enum: ['left', 'right'], description: 'Mouse button. Default left.' },
          doubleClick: { type: 'string', enum: ['yes', 'no'], description: 'Use yes to double click (for example to open a desktop icon).' },
        },
        required: ['target'],
      },
    },
    needsConfirmation(args) {
      const target = sanitizeText(args.target || '', 120);
      if (!target) return null;
      const kind = args.doubleClick === 'yes' ? 'double click' : args.button === 'right' ? 'right click' : 'click';
      return {
        summary: `${kind} on ${target}`,
        actionLabel: 'Do it',
        cancelLabel: 'Not now',
        kind: 'desktop_click',
      };
    },
    async execute(args, ctx) {
      if (!IS_WINDOWS) return platformError();
      const config = ctx?.config || {};
      if (!hasVisionProvider(config)) {
        return { ok: false, data: { error: 'I need a Gemini or OpenAI key in the env file to find things on your screen.' } };
      }
      const target = sanitizeText(args.target || '', 120);
      if (!target) return { ok: false, data: { error: 'Tell me what you want me to click.' } };

      const shot = await captureScreen();
      const answer = await askVision({
        config,
        jpegBase64: shot.jpegBase64,
        mime: shot.mime,
        prompt: buildLocatePrompt(target),
        json: true,
      });
      shot.jpegBase64 = '';
      const located = parseLocateResponse(answer);
      if (!located.found) {
        return { ok: false, data: { error: `I couldn't spot ${target} on the screen.` } };
      }
      const px = pointToScreenPixels(located, shot.screen);
      if (!px) return { ok: false, data: { error: `I couldn't work out where ${target} is.` } };

      const double = args.doubleClick === 'yes';
      await clickAt(px.x, px.y, { button: args.button === 'right' ? 'right' : 'left', double });
      return { ok: true, data: { spoken: `Clicked ${target}.`, clicked: target } };
    },
  },
];
