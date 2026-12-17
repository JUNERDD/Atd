/** A plugin's standalone surface (`window` or `panel`) by its plugin and item name. */
export interface PluginSurfaceWindowRequest {
  pluginId: string;
  surface: string;
  /** Wait for this approved plugin revision to load in a visible window. */
  expectedRevision?: string;
  /** Identifies this operation while the verified window is loading. */
  operationId?: string;
  /** The foreground task approved this revision after the call ended. */
  fromTask?: true;
}

/** Plugin surfaces the shell hosts in native windows of their own (C36). */
export interface PluginSurfacesBridge {
  /**
   * Opens the surface, or brings it forward when it is open. Rejects for an unknown surface, an
   * embedded type or a plugin that is off.
   */
  open(request: PluginSurfaceWindowRequest): Promise<void>;
  /** Cancel only an unshown window for this operation. */
  cancelOpening(request: { operationId: string }): Promise<void>;
}
