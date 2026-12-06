import type { PgMigration } from './001_initial_pg.ts';

/**
 * Version 5 reserved intentionally as a non-destructive historical placeholder.
 * No removed module, configuration, or external integration is recreated or activated.
 */
export const migration005LegacySlotPg: PgMigration = {
  version: 5,
  name: '005_legacy_slot_reserved',
  async up() {
    // Intentionally empty: preserves sequential migration numbering without activating removed modules.
  },
};
