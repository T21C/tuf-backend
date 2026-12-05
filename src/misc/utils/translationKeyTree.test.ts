import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatTranslationKeyTree,
  getTranslationLeafValue,
} from './translationKeyTree.js';

test('formats nested keys as a Windows TREE with English values', () => {
  const lines = formatTranslationKeyTree([
    {path: 'helper.body', value: 'Keep this tab'},
    {path: 'title', value: 'Home'},
  ]);
  assert.deepEqual(lines, [
    '├───helper',
    '│   └───body : Keep this tab',
    '└───title : Home',
  ]);
});

test('formats extra keys without values', () => {
  const lines = formatTranslationKeyTree(['old.unused', 'gone'], {
    includeValues: false,
  });
  assert.deepEqual(lines, [
    '├───old',
    '│   └───unused',
    '└───gone',
  ]);
});

test('formats missing files by slash path', () => {
  const lines = formatTranslationKeyTree(['common/main.json', 'pages/home.json'], {
    includeValues: false,
    separator: '/',
  });
  assert.deepEqual(lines, [
    '├───common',
    '│   └───main.json',
    '└───pages',
    '    └───home.json',
  ]);
});

test('reads a nested English leaf for verify output', () => {
  assert.equal(
    getTranslationLeafValue({helper: {body: 'Keep this tab'}}, 'helper.body'),
    'Keep this tab',
  );
});
