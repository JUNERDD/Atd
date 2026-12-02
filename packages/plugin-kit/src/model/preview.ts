import { Type, type Static } from 'typebox';
import {
  NormalizedPluginSchema,
  PluginSourceSpecSchema,
  ResolvedSourceSchema,
} from './manifest.js';
import {
  InstallReviewSchema,
  PluginFingerprintSchema,
  PreviewPermissionsSchema,
} from './review.js';

/**
 * A fetched, normalized bundle waiting for the user to confirm installation, as returned and as
 * stored in `staging/<previewId>/preview.json` until it is installed or expires.
 */
export const InstallPreviewSchema = Type.Object(
  {
    previewId: Type.String({ pattern: '^[A-Za-z0-9-]{1,64}$' }),
    expiresAt: Type.String(),
    source: PluginSourceSpecSchema,
    resolved: ResolvedSourceSchema,
    revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }),
    plugin: NormalizedPluginSchema,
    fingerprint: PluginFingerprintSchema,
    /** Set when a plugin with this id is already installed: confirming updates it. */
    existing: Type.Optional(
      Type.Object(
        { revision: Type.String(), source: PluginSourceSpecSchema },
        { additionalProperties: false },
      ),
    ),
    /** Executables and endpoints the user should review before confirming. */
    review: InstallReviewSchema,
    permissions: PreviewPermissionsSchema,
    /** `engines.atd` against the installer's host API version, when the plugin declares it. */
    engine: Type.Optional(
      Type.Object(
        { required: Type.String(), compatible: Type.Boolean() },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type InstallPreview = Static<typeof InstallPreviewSchema>;
