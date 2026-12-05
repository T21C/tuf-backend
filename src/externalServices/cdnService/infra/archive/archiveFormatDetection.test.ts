import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { detectArchiveFormatFromFile } from './archiveService.js';

const RAR5_SIGNATURE = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

function withTempFile(name: string, bytes: Buffer, fn: (filePath: string) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-format-'));
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, bytes);
    try {
        fn(filePath);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
}

void test('RAR bytes win over a .zip filename', () => {
    withTempFile('assembled.bin', Buffer.concat([RAR5_SIGNATURE, Buffer.alloc(64)]), filePath => {
        assert.equal(detectArchiveFormatFromFile(filePath, 'BASS ICONS.zip'), 'rar');
    });
});

void test('ZIP bytes win over a .rar filename', () => {
    withTempFile('upload.rar', Buffer.concat([ZIP_SIGNATURE, Buffer.alloc(64)]), filePath => {
        assert.equal(detectArchiveFormatFromFile(filePath, 'level.rar'), 'zip');
    });
});

void test('tar is detected from the ustar marker at offset 257', () => {
    const header = Buffer.alloc(512);
    header.write('ustar', 257, 'ascii');
    withTempFile('assembled.bin', header, filePath => {
        assert.equal(detectArchiveFormatFromFile(filePath, 'level.zip'), 'tar');
    });
});

void test('unrecognised bytes fall back to the filename hint, then the path', () => {
    const unknown = Buffer.alloc(64, 0x41);
    withTempFile('assembled.bin', unknown, filePath => {
        assert.equal(detectArchiveFormatFromFile(filePath, 'level.7z'), '7z');
        assert.equal(detectArchiveFormatFromFile(filePath, 'no-extension'), null);
        assert.equal(detectArchiveFormatFromFile(filePath), null);
    });
    withTempFile('upload.zip', unknown, filePath => {
        assert.equal(detectArchiveFormatFromFile(filePath, 'no-extension'), 'zip');
    });
});

void test('an unreadable path falls back to names only', () => {
    const missing = path.join(os.tmpdir(), `archive-format-missing-${process.pid}`, 'x.rar');
    assert.equal(detectArchiveFormatFromFile(missing, 'level.zip'), 'zip');
    assert.equal(detectArchiveFormatFromFile(missing), 'rar');
});
