/**
 * Utility Tool: Persistent Tasks (tasks: add, list, complete, delete)
 * Enforces explicit confirmation before deleting a task.
 */

import crypto from 'node:crypto';
import { readTasks, writeTasks } from '../lib/store.js';
import { sanitizeText } from '../lib/safety.js';

export const taskTools = [
  {
    feature: 'utilities',
    icon: 'tasks',
    schema: {
      name: 'tasks',
      description: 'Manage the local task list (add, list, complete, or delete tasks). Deleting requires explicit user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'list', 'complete', 'delete'], description: 'Operation to perform.' },
          text: { type: 'string', description: 'Task text for add, or keyword match for complete/delete.' },
          id: { type: 'string', description: 'Optional exact task ID.' },
        },
        required: ['action'],
      },
    },
    needsConfirmation(args) {
      if (String(args.action || '').toLowerCase() === 'delete') {
        const target = sanitizeText(args.text || args.id || 'that task', 120);
        return {
          summary: `delete the task matching "${target}"`,
          actionLabel: 'Delete Task',
        };
      }
      return null;
    },
    async execute(args) {
      const action = String(args.action || 'list').toLowerCase();
      const text = sanitizeText(args.text || '', 140);
      const id = sanitizeText(args.id || '', 64);
      const list = readTasks();

      if (action === 'add') {
        if (!text) return { ok: false, data: { error: 'Task text is required.' } };
        const task = {
          id: `tsk-${crypto.randomBytes(3).toString('hex')}`,
          text,
          done: false,
          createdAt: new Date().toISOString(),
        };
        list.unshift(task);
        writeTasks(list);
        return { ok: true, data: { action: 'add', task, tasks: list } };
      }

      if (action === 'complete') {
        const target = list.find(
          (t) => (id && t.id === id) || (!t.done && text && t.text.toLowerCase().includes(text.toLowerCase()))
        );
        if (!target) {
          return { ok: false, data: { error: `No open task matching "${text || id}".`, tasks: list } };
        }
        target.done = true;
        writeTasks(list);
        return { ok: true, data: { action: 'complete', task: target, tasks: list } };
      }

      if (action === 'delete') {
        const idx = list.findIndex(
          (t) => (id && t.id === id) || (text && t.text.toLowerCase().includes(text.toLowerCase()))
        );
        if (idx === -1) {
          return { ok: false, data: { error: `No task matching "${text || id}".`, tasks: list } };
        }
        const [removed] = list.splice(idx, 1);
        writeTasks(list);
        return { ok: true, data: { action: 'delete', removed, tasks: list } };
      }

      return { ok: true, data: { action: 'list', tasks: list } };
    },
  },
];
