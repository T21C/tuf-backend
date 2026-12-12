import assert from 'node:assert/strict';
import test from 'node:test';
import {permissionFlags} from '@/config/constants.js';
import {canAssignCurationType} from '@/misc/utils/data/curationTypeUtils.js';
import {curationTypeAbilities} from '@/config/constants.js';
import {
  CURATION_ROLE_FLAGS,
  RATING_MANAGER_ROLE_FLAGS,
  canApplyAutoRank,
  canCastManagerVote,
  canCurate,
  canModerateCuration,
  canUseCurationZen,
  flagsAfterRoleGrant,
  isRatingManager,
} from './permissionUtils.js';

const curator = permissionFlags.CURATOR;
const headCurator = permissionFlags.HEAD_CURATOR;
const rater = permissionFlags.RATER;
const superAdmin = permissionFlags.SUPER_ADMIN;
const both = permissionFlags.RATER | permissionFlags.CURATOR | permissionFlags.HEAD_CURATOR;

test('curation and rating-manager role bits do not overlap', () => {
  const curationMask = CURATION_ROLE_FLAGS.reduce((acc, flag) => acc | flag, 0n);
  const ratingMask = RATING_MANAGER_ROLE_FLAGS.reduce((acc, flag) => acc | flag, 0n);
  assert.equal(curationMask & ratingMask, 0n);
  assert.equal(curationMask & permissionFlags.SUPER_ADMIN, 0n);
  assert.equal(ratingMask & permissionFlags.SUPER_ADMIN, 0n);
  assert.equal(CURATION_ROLE_FLAGS.includes(permissionFlags.RATER as never), false);
  assert.equal(RATING_MANAGER_ROLE_FLAGS.includes(permissionFlags.CURATOR as never), false);
  assert.equal(RATING_MANAGER_ROLE_FLAGS.includes(permissionFlags.HEAD_CURATOR as never), false);
});

test('rating managers cannot curate, and curators are not rating managers', () => {
  assert.equal(canCurate(rater), false);
  assert.equal(canUseCurationZen(rater), false);
  assert.equal(canModerateCuration(rater), false);
  assert.equal(isRatingManager(curator), false);
  assert.equal(isRatingManager(headCurator), false);
  assert.equal(canCastManagerVote(curator), false);
  assert.equal(canCastManagerVote(headCurator), false);
  assert.equal(canApplyAutoRank(curator), false);

  assert.equal(canCurate(curator), true);
  assert.equal(canCurate(headCurator), true);
  assert.equal(canModerateCuration(headCurator), true);
  assert.equal(canModerateCuration(curator), false);
  assert.equal(isRatingManager(rater), true);
  assert.equal(canCastManagerVote(rater), true);

  assert.equal(canCurate(superAdmin), true);
  assert.equal(isRatingManager(superAdmin), true);
  assert.equal(canCastManagerVote(superAdmin), false);
  assert.equal(canModerateCuration(superAdmin), true);
});

test('holding both exclusive roles grants neither side unless the user is a super admin', () => {
  assert.equal(canCurate(both), false);
  assert.equal(isRatingManager(both), false);
  assert.equal(canCastManagerVote(both), false);
  assert.equal(canModerateCuration(both), false);

  const adminBoth = both | permissionFlags.SUPER_ADMIN;
  assert.equal(canCurate(adminBoth), true);
  assert.equal(isRatingManager(adminBoth), true);
  assert.equal(canModerateCuration(adminBoth), true);
});

test('granting one exclusive role clears the other', () => {
  const asRater = flagsAfterRoleGrant(both, permissionFlags.RATER);
  assert.equal((asRater & permissionFlags.RATER) === permissionFlags.RATER, true);
  assert.equal((asRater & permissionFlags.CURATOR) === permissionFlags.CURATOR, false);
  assert.equal((asRater & permissionFlags.HEAD_CURATOR) === permissionFlags.HEAD_CURATOR, false);

  const asCurator = flagsAfterRoleGrant(both, permissionFlags.CURATOR);
  assert.equal((asCurator & permissionFlags.CURATOR) === permissionFlags.CURATOR, true);
  assert.equal((asCurator & permissionFlags.RATER) === permissionFlags.RATER, false);
  assert.equal((asCurator & permissionFlags.HEAD_CURATOR) === permissionFlags.HEAD_CURATOR, true);

  const asHead = flagsAfterRoleGrant(rater, permissionFlags.HEAD_CURATOR);
  assert.equal((asHead & permissionFlags.HEAD_CURATOR) === permissionFlags.HEAD_CURATOR, true);
  assert.equal((asHead & permissionFlags.RATER) === permissionFlags.RATER, false);

  const admin = flagsAfterRoleGrant(both | permissionFlags.SUPER_ADMIN, permissionFlags.RATER);
  assert.equal((admin & permissionFlags.SUPER_ADMIN) === permissionFlags.SUPER_ADMIN, true);
  assert.equal((admin & permissionFlags.CURATOR) === permissionFlags.CURATOR, false);
});

test('rating managers cannot assign curation types', () => {
  const abilities = curationTypeAbilities.CURATOR_ASSIGNABLE;
  assert.equal(canAssignCurationType(permissionFlags.RATER | permissionFlags.CURATOR, abilities), false);
  assert.equal(canAssignCurationType(permissionFlags.RATER | permissionFlags.HEAD_CURATOR, abilities), false);
  assert.equal(canAssignCurationType(permissionFlags.CURATOR, abilities), true);
  assert.equal(canAssignCurationType(permissionFlags.HEAD_CURATOR, 0n), true);
  assert.equal(
    canAssignCurationType(permissionFlags.SUPER_ADMIN | permissionFlags.RATER, 0n),
    true,
  );
});
