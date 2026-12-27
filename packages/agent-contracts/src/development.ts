import { Type, type Static } from 'typebox';

/** The development-only import reports counts, never credentials. */
export const DevelopmentSyncResponseSchema = Type.Object(
  {
    settings: Type.Boolean(),
    providers: Type.Integer({ minimum: 0 }),
    commands: Type.Integer({ minimum: 0 }),
    skills: Type.Integer({ minimum: 0 }),
    agents: Type.Integer({ minimum: 0 }),
    backupDir: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export type DevelopmentSyncResponse = Static<typeof DevelopmentSyncResponseSchema>;
