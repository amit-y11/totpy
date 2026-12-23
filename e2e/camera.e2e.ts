import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'puppeteer-core';
import {
  type Extension,
  currentView,
  fill,
  launch,
  openPopup,
  visibleIssuers,
  waitForToast,
  waitForView,
} from './helpers.ts';

// otpauth://totp/Camera:me?secret=JBSWY3DPEHPK3PXP&issuer=Camera
const QR = [
  '#######.#..###..#.#.###...#######',
  '#.....#.###.#...###..#..#.#.....#',
  '#.###.#...###.####.###.#..#.###.#',
  '#.###.#...#....###.#.##...#.###.#',
  '#.###.#.####.##.##..##....#.###.#',
  '#.....#.#..#...#.#...#..#.#.....#',
  '#######.#.#.#.#.#.#.#.#.#.#######',
  '........#.###..#...#...#.........',
  '###..##.###..###.###...#.####..##',
  '#..#.#..###..#.#...##..##..#.#.##',
  '#..#####...#....#...##.#.##...#.#',
  '..####.#.#...#.##.#...########.#.',
  '#..####.##.###.#.##.......##...##',
  '###.........#..#..###.##..#..#..#',
  '.###.######.###.#.####.#.######.#',
  '####.#..#..##.#...#.....##...#...',
  '.##.#.#..##..###..#.#.###.#..#.##',
  '.#..#..###...###..##.####.##..###',
  '...####.##.#.....#.#.#.#...####.#',
  '#.#.##.#.....#...#....#.##.#.....',
  '##..#.#.##.###.##.##..#.#.#.....#',
  '.##.##.##.#.#..#.###...##.##..###',
  '###.#.#...#.###.####.####.#..#..#',
  '...#.#.######.#####.##.#.#.##..##',
  '###..#####...##...##.##.######...',
  '........##...##..####..##...###.#',
  '#######..#.#...#.##...#.#.#.#...#',
  '#.....#.#....#...####.#.#...#....',
  '#.###.#...####....##...#######.##',
  '#.###.#.....#..#.##....#.#..###.#',
  '#.###.#.#.#.###.#.#...###...#..##',
  '#.....#.#..##.##.#...#..#....#...',
  '#######.##...###..###.#.##..#...#',
];

/** A video of `QR` on a white background, in the format Chrome's fake camera plays. */
function qrVideo(): Buffer {
  const [width, height, scale] = [640, 480, 10];
  const left = (width - QR.length * scale) / 2;
  const top = (height - QR.length * scale) / 2;
  const luma = Buffer.alloc(width * height, 235);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const module = QR[Math.floor((y - top) / scale)]?.[Math.floor((x - left) / scale)];
      if (module === '#') luma[y * width + x] = 16;
    }
  }
  const chroma = Buffer.alloc((width * height) / 2, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma]);
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`);
  return Buffer.concat([header, frame, frame]);
}

const formValues = (page: Page) =>
  page.$eval('#edit-form', (form) => {
    const data = new FormData(form as HTMLFormElement);
    return ['issuer', 'account', 'secret'].map((name) => data.get(name));
  });

const cameraIsOff = (page: Page) =>
  page.$eval('#camera-video', (video) => (video as HTMLVideoElement).srcObject === null);

describe('camera', () => {
  let ext: Extension;
  let page: Page;
  let dir = '';

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'totpy-camera-'));
    const video = join(dir, 'qr.y4m');
    writeFileSync(video, qrVideo());
    ext = await launch({
      args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
    });
    page = await openPopup(ext);
    await fill(page, '#setup-form [name=password]', 'correct horse battery');
    await fill(page, '#setup-form [name=confirm]', 'correct horse battery');
    await page.click('#setup-form button[type=submit]');
    await waitForView(page, 'recovery');
    await page.click('#recovery-ack');
    await page.click('#recovery-done');
    await waitForView(page, 'passkey');
    await page.click('#passkey-skip');
    await waitForView(page, 'list');
  });

  after(async () => {
    await ext?.browser.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('asks for access in a tab, because popups cannot show the prompt', async () => {
    const popup = await openPopup(ext);
    await popup.click('#btn-add');
    await waitForView(popup, 'edit');
    await popup.click('#btn-camera');
    const target = await ext.browser.waitForTarget((t) => t.url().endsWith('popup.html?camera'));
    const tab = (await target.page())!;
    await waitForView(tab, 'camera');
    assert.equal(await tab.$eval('#btn-scan', (el) => (el as HTMLElement).hidden), true);
    await tab.close();
  });

  test('scans a QR code once access is granted', async () => {
    await ext.browser.defaultBrowserContext().overridePermissions(ext.url(''), ['camera']);
    await page.bringToFront();
    await page.click('#btn-add');
    await page.click('#btn-camera');
    await waitForToast(page, 'Details filled in');
    assert.equal(await currentView(page), 'edit');
    assert.deepEqual(await formValues(page), ['Camera', 'me', 'JBSWY3DPEHPK3PXP']);
    assert.equal(await cameraIsOff(page), true);

    await page.click('#edit-form button[type=submit]');
    await waitForView(page, 'list');
    assert.deepEqual(await visibleIssuers(page), ['Camera']);
  });

  test('going back turns the camera off', async () => {
    await page.click('#btn-add');
    // Keep the scan from finishing, so that only Back can end it.
    await page.evaluate(() => {
      const original = window.createImageBitmap;
      window.createImageBitmap = (() =>
        original(new ImageData(8, 8))) as typeof window.createImageBitmap;
    });
    await page.click('#btn-camera');
    await page.waitForFunction(
      () => document.querySelector<HTMLVideoElement>('#camera-video')?.srcObject,
    );
    const track = await page.evaluateHandle(() => {
      const video = document.querySelector<HTMLVideoElement>('#camera-video')!;
      return (video.srcObject as MediaStream).getVideoTracks()[0]!;
    });
    await page.click('#camera-back');
    await waitForView(page, 'edit');
    assert.equal(await track.evaluate((t) => t.readyState), 'ended');
    await page.waitForFunction(
      () => document.querySelector<HTMLVideoElement>('#camera-video')?.srcObject === null,
    );
    assert.deepEqual(await formValues(page), ['', '', '']);
  });

  test('explains what to do when access is blocked', async () => {
    await ext.browser.defaultBrowserContext().overridePermissions(ext.url(''), []);
    const tab = await ext.browser.newPage();
    await tab.goto(ext.url('popup/popup.html?camera'));
    await tab.waitForSelector('#camera-failed:not([hidden])');
    const message = await tab.$eval('#camera-error', (el) => el.textContent ?? '');
    assert.match(message, /^Camera access is blocked/);

    await ext.browser.defaultBrowserContext().overridePermissions(ext.url(''), ['camera']);
    await tab.bringToFront();
    await tab.click('#camera-retry');
    await waitForToast(tab, 'Details filled in');
    await tab.close();
  });
});
