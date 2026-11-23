import test from 'node:test';
import assert from 'node:assert/strict';

import { matchFastIntent } from '../lib/fast-intents.js';
import { getRegisteredTool, executeRegisteredTool } from '../tools/registry.js';
import { closeWindow, closeTab, listDesktopFiles } from '../lib/desktop.js';

test('Fast Intents: routes "close window", "close tab", "stop", and "check desktop"', () => {
  const features = { desktop_control: true };

  const closeWin = matchFastIntent('please close the window', features);
  assert.ok(closeWin);
  assert.equal(closeWin.tool, 'close_window');

  const closeTabIntent = matchFastIntent('close this tab', features);
  assert.ok(closeTabIntent);
  assert.equal(closeTabIntent.tool, 'close_tab');

  const stopIntent = matchFastIntent('Aria stop speaking', features);
  assert.ok(stopIntent);
  assert.equal(stopIntent.tool, 'stop_action');

  const checkDesk = matchFastIntent('check my desktop', features);
  assert.ok(checkDesk);
  assert.equal(checkDesk.tool, 'list_desktop_files');
});

test('Desktop Tools: close_window, close_tab, stop_action, and list_desktop_files are registered', async () => {
  assert.ok(getRegisteredTool('close_window'));
  assert.ok(getRegisteredTool('close_tab'));
  assert.ok(getRegisteredTool('stop_action'));
  assert.ok(getRegisteredTool('list_desktop_files'));

  // stop_action executes instantly with spoken confirmation
  const stopRes = await executeRegisteredTool('stop_action', {}, { features: { desktop_control: true } });
  assert.ok(stopRes.ok);
  assert.equal(stopRes.data.spoken, 'Stopped.');

  // list_desktop_files lists user desktop items
  const deskRes = await executeRegisteredTool('list_desktop_files', {}, { features: { desktop_control: true } });
  assert.ok(deskRes.ok);
  assert.ok(Array.isArray(deskRes.data.files));
});

test('App & Tab opening: routes "Aria, open the youtube", "open tab", URLs, and returns url', async () => {
  const features = { desktop_control: true };

  // All YouTube speech variations route directly to open_app
  const yt1 = matchFastIntent('Aria, open the youtube', features);
  assert.ok(yt1);
  assert.equal(yt1.tool, 'open_app');
  assert.equal(yt1.args.name, 'youtube');

  const yt2 = matchFastIntent('Aria open youtube', features);
  assert.ok(yt2);
  assert.equal(yt2.args.name, 'youtube');

  const yt3 = matchFastIntent('open a tab for youtube', features);
  assert.ok(yt3);
  assert.equal(yt3.args.name, 'youtube');

  const yt4 = matchFastIntent('open youtube tab', features);
  assert.ok(yt4);
  assert.equal(yt4.args.name, 'youtube');

  // Tab opening commands
  const tab1 = matchFastIntent('open new tab', features);
  assert.ok(tab1);
  assert.equal(tab1.tool, 'open_tab');

  const tab2 = matchFastIntent('open a new tab', features);
  assert.ok(tab2);
  assert.equal(tab2.tool, 'open_tab');

  // Any domain/link routes to open_app
  const link1 = matchFastIntent('open reddit.com', features);
  assert.ok(link1);
  assert.equal(link1.tool, 'open_app');

  // open_app returns url for browser client tab launching
  const fakeApi = { launchApp: async () => {} };
  const ytExec = await executeRegisteredTool('open_app', { name: 'youtube' }, { features, api: fakeApi });
  assert.ok(ytExec.ok);
  assert.equal(ytExec.data.url, 'https://www.youtube.com');

  // open_tab returns clean response
  const tabExec = await executeRegisteredTool('open_tab', {}, { features, api: fakeApi });
  assert.ok(tabExec.ok);
  assert.equal(tabExec.data.action, 'open_tab');
});
