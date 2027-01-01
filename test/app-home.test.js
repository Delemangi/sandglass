import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

import { findAppHome } from '../scripts/app-home.js';

const LINUX = path.join('/home/me', '.config', 'herdr-app');
const WINDOWS = path.join('/mnt/c/Users/me', '.config', 'herdr-app');
const WSL = '6.6.87.2-microsoft-standard-WSL2';

// `used`: the folders Herdr has written its files to.
const find = ({
  env = {},
  platform = 'linux',
  release = WSL,
  used = [],
  windowsHome = () => '/mnt/c/Users/me',
}) =>
  findAppHome({
    env,
    exists: (file) => used.includes(path.dirname(file)),
    home: '/home/me',
    platform,
    release,
    windowsHome,
  });

const neverAsked = () => assert.fail('asked Windows');

describe("Herdr's folder", () => {
  test("is Windows' when Herdr there works in this distribution", () => {
    assert.deepEqual(find({ used: [WINDOWS] }), {
      appHome: WINDOWS,
      platform: 'win32',
    });
  });

  test('is the one here when a Linux Herdr uses it, or none is known', () => {
    const here = { appHome: LINUX, platform: 'linux' };
    assert.deepEqual(find({ used: [LINUX, WINDOWS] }), here);
    assert.deepEqual(find({}), here);
    assert.deepEqual(find({ windowsHome: () => null }), here);
  });

  test('does not ask Windows outside WSL', () => {
    for (const platform of ['linux', 'darwin', 'win32']) {
      const release = platform === 'linux' ? '6.12.0-amd64' : WSL;
      const found = find({
        platform,
        release,
        used: [WINDOWS],
        windowsHome: neverAsked,
      });
      assert.deepEqual(found, { appHome: LINUX, platform });
    }
  });

  test('is $HERDR_APP_HOME when that is set', () => {
    const env = { HERDR_APP_HOME: '/elsewhere' };
    assert.deepEqual(find({ env, used: [WINDOWS] }), {
      appHome: '/elsewhere',
      platform: 'linux',
    });
  });
});
