import assert from 'node:assert/strict';
import test from 'node:test';
import {permissionFlags} from '@/config/constants.js';
import {
  allowsTranslatorStaffRead,
  isSuperAdminOrTranslatorRead,
} from './permissionUtils.js';

const translator = permissionFlags.TRANSLATOR;
const superAdmin = permissionFlags.SUPER_ADMIN;
const rater = permissionFlags.RATER;

test('translators may only bypass staff gates on GET and HEAD', () => {
  assert.equal(allowsTranslatorStaffRead(translator, 'GET'), true);
  assert.equal(allowsTranslatorStaffRead(translator, 'HEAD'), true);
  assert.equal(allowsTranslatorStaffRead(translator, 'get'), true);
  assert.equal(allowsTranslatorStaffRead(translator, 'POST'), false);
  assert.equal(allowsTranslatorStaffRead(translator, 'PUT'), false);
  assert.equal(allowsTranslatorStaffRead(translator, 'PATCH'), false);
  assert.equal(allowsTranslatorStaffRead(translator, 'DELETE'), false);
});

test('non-translators never get the staff-read bypass', () => {
  assert.equal(allowsTranslatorStaffRead(rater, 'GET'), false);
  assert.equal(allowsTranslatorStaffRead(superAdmin, 'GET'), false);
  assert.equal(allowsTranslatorStaffRead(0n, 'GET'), false);
  assert.equal(allowsTranslatorStaffRead(null, 'GET'), false);
});

test('translator read is not treated as super-admin for writes', () => {
  assert.equal(isSuperAdminOrTranslatorRead(translator, 'GET'), true);
  assert.equal(isSuperAdminOrTranslatorRead(translator, 'HEAD'), true);
  assert.equal(isSuperAdminOrTranslatorRead(translator, 'POST'), false);
  assert.equal(isSuperAdminOrTranslatorRead(translator, 'DELETE'), false);
  assert.equal(isSuperAdminOrTranslatorRead(superAdmin, 'POST'), true);
  assert.equal(isSuperAdminOrTranslatorRead(superAdmin, 'GET'), true);
});
