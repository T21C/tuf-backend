import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectLevelZipFetchUrl,
  inspectLevelZipRedirect,
  isBlockedLevelZipAddress,
  parseGoogleDriveVirusScanConfirmUrl,
  resolveDirectDownloadUrl,
} from './levelZipFetchPolicy.js';

const open = {isCdnUrl: () => false};
const cdn = {isCdnUrl: (url: string) => url.startsWith('https://api.tuforums.com/cdn')};

void test('level zip address check rejects non-public targets and accepts public ones', () => {
  for (const ip of [
    '127.0.0.1',
    '127.0.0.2',
    '10.1.2.3',
    '192.168.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '169.254.169.254',
    '0.0.0.0',
    '100.64.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '2002:7f00:1::',
    '2001:db8::1',
    '64:ff9b::1',
    '100::1',
  ]) {
    assert.equal(isBlockedLevelZipAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '::ffff:8.8.8.8', '2002:0808:0808::', '2606:4700:4700::1111']) {
    assert.equal(isBlockedLevelZipAddress(ip), false, ip);
  }
});

void test('level zip url admission is the same check for the original link and a redirect', () => {
  const accepted = inspectLevelZipFetchUrl('https://files.example/pack.zip', open);
  assert.equal(accepted.ok, true);

  for (const raw of [
    'http://127.0.0.1/a.zip',
    'https://[::1]/a.zip',
    'https://localhost/a.zip',
    'https://foo.localhost/a.zip',
    'https://metadata.google.internal/latest/meta-data/',
    'https://link.local/a.zip',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ]) {
    const verdict = inspectLevelZipFetchUrl(raw, open);
    assert.equal(verdict.ok, false, raw);
  }

  assert.equal(inspectLevelZipFetchUrl('https://user:pass@files.example/a.zip', open).ok, false);
  const cdnVerdict = inspectLevelZipFetchUrl('https://api.tuforums.com/cdn/zips/a.zip', cdn);
  assert.equal(cdnVerdict.ok, false);
  if (!cdnVerdict.ok) assert.equal(cdnVerdict.reason, 'cdn');

  const relative = inspectLevelZipRedirect('https://files.example/dl', '/pack.zip', open);
  assert.equal(relative.ok, true);
  if (relative.ok) assert.equal(relative.url.href, 'https://files.example/pack.zip');

  const redirected = inspectLevelZipRedirect('https://files.example/a.zip', 'http://169.254.169.254/latest/meta-data/', open);
  assert.equal(redirected.ok, false);
  if (!redirected.ok) assert.equal(redirected.reason, 'blocked-host');

  const toCdn = inspectLevelZipRedirect('https://files.example/a.zip', 'https://api.tuforums.com/cdn/zips/a.zip', cdn);
  assert.equal(toCdn.ok, false);
  if (!toCdn.ok) assert.equal(toCdn.reason, 'cdn');
});

void test('drive confirm urls go through the same admission check as any other link', () => {
  assert.equal(
    resolveDirectDownloadUrl('https://drive.google.com/file/d/abc_123/view'),
    'https://drive.usercontent.google.com/download?id=abc_123',
  );
  assert.equal(
    resolveDirectDownloadUrl('https://drive.google.com.evil.example/file/d/abc/view'),
    'https://drive.google.com.evil.example/file/d/abc/view',
  );

  const discordZip =
    'https://cdn.discord.com/attachments/111/222/level.zip?ex=abc&is=def&hm=ghi';
  assert.equal(
    resolveDirectDownloadUrl(discordZip),
    'https://fixcdn.hyonsu.com/attachments/111/222/level.zip?ex=abc&is=def&hm=ghi',
  );
  assert.equal(
    resolveDirectDownloadUrl('http://cdn.discordapp.com:443/attachments/1/2/pack.zip'),
    'https://fixcdn.hyonsu.com/attachments/1/2/pack.zip',
  );
  assert.equal(
    resolveDirectDownloadUrl('https://media.discordapp.net/attachments/9/8/chart.zip'),
    'https://fixcdn.hyonsu.com/attachments/9/8/chart.zip',
  );
  assert.equal(
    resolveDirectDownloadUrl('https://cdn.discord.com/avatars/1/a.png'),
    'https://cdn.discord.com/avatars/1/a.png',
  );
  assert.equal(
    resolveDirectDownloadUrl('https://cdn.discord.com.evil.example/attachments/1/2/a.zip'),
    'https://cdn.discord.com.evil.example/attachments/1/2/a.zip',
  );
  assert.equal(
    resolveDirectDownloadUrl('https://fixcdn.hyonsu.com/attachments/1/2/a.zip'),
    'https://fixcdn.hyonsu.com/attachments/1/2/a.zip',
  );

  const html = [
    '<html><form id="download-form" action="http://169.254.169.254/latest/meta-data/">',
    '<input type="hidden" name="id" value="file">',
    '</form></html>',
  ].join('');
  const confirm = parseGoogleDriveVirusScanConfirmUrl(html);
  assert.ok(confirm);
  const verdict = inspectLevelZipFetchUrl(confirm!, open);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.equal(verdict.reason, 'blocked-host');

  const safeHtml = [
    '<form id="download-form" action="https://drive.usercontent.google.com/download">',
    '<input name="id" value="abc">',
    '</form>',
  ].join('');
  const safeConfirm = parseGoogleDriveVirusScanConfirmUrl(safeHtml);
  assert.equal(inspectLevelZipFetchUrl(safeConfirm!, open).ok, true);
});
