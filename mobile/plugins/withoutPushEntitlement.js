// SPDX-License-Identifier: AGPL-3.0-only
// Leaves the push entitlement out of an iOS build signed with a free Apple
// ID, which can't sign it (IOS_FREE_TEAM, app.config.ts). Not listing the
// expo-notifications plugin isn't enough: Expo applies it to every project
// that has the package. Mods run last added first, so app.config.ts lists
// this plugin first, to run after the one that adds the entitlement.
const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withoutPushEntitlement(config) {
  return withEntitlementsPlist(config, (c) => {
    delete c.modResults["aps-environment"];
    return c;
  });
};
