/** A plugin's standalone surface (`window` or `panel`) by its plugin and item name. */
export interface PluginSurfaceWindowRequest {
  pluginId: string;
  surface: string;
}

/** Plugin surfaces the shell hosts in native windows of their own (C36). */
export interface PluginSurfacesBridge {
  /**
   * Opens the surface, or brings it forward when it is open. Rejects for an unknown surface, an
   * embedded type or a plugin that is off.
   */
  open(request: PluginSurfaceWindowRequest): Promise<void>;
}
