import { initializeAuthAssociations } from './auth/associations.js';
import { initializeCreditsAssociations } from './credits/associations.js';
import { initializeLevelsAssociations } from './levels/associations.js';
import { initializePassesAssociations } from './passes/associations.js';
import { initializePlayersAssociations } from './players/associations.js';
import { initializeSubmissionsAssociations } from './submissions/associations.js';
import { initializeAnnouncementsAssociations } from './announcements/associations.js';
import { initializeCurationsAssociations } from './curations/associations.js';
import { initializePacksAssociations } from './packs/associations.js';
import { initializeArtistsAssociations } from './artists/associations.js';
import { initializeSongsAssociations } from './songs/associations.js';
import { initializeDiscordAssociations } from './discord/associations.js';
import { initializeTournamentsAssociations } from './tournaments/associations.js';
import { initializeOAuthAsAssociations } from './oauth/associations.js';
import { initializeNotificationAssociations } from './notifications/associations.js';
import { initializeLevelCacheHooks } from './levels/hooks.js';
import { initializeMiscAssociations } from './misc/associations.js';
import { initializeKeyboardsAssociations } from './keyboards/index.js';
import { initializeRulesAssociations } from './rules/associations.js';

export function initializeAssociations() {
  // Initialize all model associations by calling individual association functions
  initializeAuthAssociations();
  initializeNotificationAssociations();
  initializeCreditsAssociations();
  initializeLevelsAssociations();
  initializePassesAssociations();
  initializePlayersAssociations();
  initializeSubmissionsAssociations();
  initializeAnnouncementsAssociations();
  initializeCurationsAssociations();
  initializePacksAssociations();
  initializeArtistsAssociations();
  initializeSongsAssociations();
  initializeDiscordAssociations();
  initializeTournamentsAssociations();
  initializeOAuthAsAssociations();
  initializeMiscAssociations();
  initializeKeyboardsAssociations();
  initializeRulesAssociations();

  // Initialize cache hooks after associations
  initializeLevelCacheHooks();
}
