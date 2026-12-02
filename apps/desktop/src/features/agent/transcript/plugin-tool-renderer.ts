import { createContext, type ReactNode } from 'react';
import type { PluginToolDetails } from '@atd/agent-contracts';
import type { BlockOf } from '../../../client/agent/transcript-schema';

/**
 * A plugin's own drawing of a call of its tool (`details.renderer`, one of its `toolRenderer`
 * surfaces). Plugin surfaces (T6) provide it through `PluginToolRendererContext`; it returns null
 * for a call it does not draw. Without a provider every plugin tool reads through the generic body.
 */
export type PluginToolRenderer = (props: {
  block: BlockOf<'tool'>;
  details: PluginToolDetails & { renderer: string };
}) => ReactNode;

export const PluginToolRendererContext = createContext<PluginToolRenderer | null>(null);
