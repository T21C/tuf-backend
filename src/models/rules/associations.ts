import RuleGroup from './RuleGroup.js';
import RuleGroupLocale from './RuleGroupLocale.js';
import Rule from './Rule.js';
import RuleLocale from './RuleLocale.js';
import RuleAction from './RuleAction.js';
import RuleIncident from './RuleIncident.js';
import PlayerSanction from './PlayerSanction.js';
import LevelRuleAssignment from './LevelRuleAssignment.js';

export function initializeRulesAssociations() {
  RuleGroup.hasMany(Rule, {foreignKey: 'groupId', as: 'rules', onDelete: 'CASCADE'});
  Rule.belongsTo(RuleGroup, {foreignKey: 'groupId', as: 'group'});
  RuleGroup.hasMany(RuleGroupLocale, {foreignKey: 'groupId', as: 'locales', onDelete: 'CASCADE'});
  RuleGroupLocale.belongsTo(RuleGroup, {foreignKey: 'groupId', as: 'group'});
  Rule.hasMany(RuleLocale, {foreignKey: 'ruleId', as: 'locales', onDelete: 'CASCADE'});
  RuleLocale.belongsTo(Rule, {foreignKey: 'ruleId', as: 'rule'});
  RuleAction.hasMany(RuleIncident, {foreignKey: 'actionId', as: 'incidents', onDelete: 'CASCADE'});
  RuleIncident.belongsTo(RuleAction, {foreignKey: 'actionId', as: 'action'});
  RuleIncident.belongsTo(Rule, {foreignKey: 'ruleId', as: 'rule'});
  RuleIncident.belongsTo(PlayerSanction, {foreignKey: 'sanctionId', as: 'sanction'});
  PlayerSanction.hasMany(RuleIncident, {foreignKey: 'sanctionId', as: 'incidents'});
  PlayerSanction.belongsTo(RuleAction, {foreignKey: 'sourceActionId', as: 'action'});
  LevelRuleAssignment.belongsTo(Rule, {foreignKey: 'ruleId', as: 'rule'});
}
