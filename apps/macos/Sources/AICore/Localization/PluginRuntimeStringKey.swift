/// The shell's copy for plugin runtimes: the native trust confirmation (``PluginTrustDialog``,
/// T8-A S9) and the status menu's background section with its actions
/// (``BackgroundRuntimesSection``, T8-C E1–E3).
public enum PluginRuntimeStringKey: String, CaseIterable, ShellCatalogKey {
  /// One argument: the plugin's name.
  case trustTitle = "pluginRuntime.trust.title"
  /// One argument: the plugin's name. Its trusted code changed.
  case trustAgainTitle = "pluginRuntime.trust.againTitle"
  case trustMessage = "pluginRuntime.trust.message"
  case trustAgainMessage = "pluginRuntime.trust.againMessage"
  case trust = "pluginRuntime.trust.trust"
  case trustAgain = "pluginRuntime.trust.trustAgain"

  case menuHeader = "pluginRuntime.menu.header"
  case menuRunning = "pluginRuntime.menu.running"
  /// One argument: the memory it uses (`84 MB`).
  case menuRunningUsage = "pluginRuntime.menu.runningUsage"
  case menuStarting = "pluginRuntime.menu.starting"
  case menuStopping = "pluginRuntime.menu.stopping"
  case menuNotRunning = "pluginRuntime.menu.notRunning"
  case menuFailed = "pluginRuntime.menu.failed"
  case menuStop = "pluginRuntime.menu.stop"
  case menuRestart = "pluginRuntime.menu.restart"
  case menuStartAgain = "pluginRuntime.menu.startAgain"
  case menuShowInSettings = "pluginRuntime.menu.showInSettings"
  /// One `%lld`: the residents running.
  case menuResidentReminder = "pluginRuntime.menu.residentReminder"
  case menuResidentReminderDetail = "pluginRuntime.menu.residentReminderDetail"
  /// One argument: the plugin's name.
  case stopFailedTitle = "pluginRuntime.error.stopTitle"
  /// One argument: the plugin's name.
  case restartFailedTitle = "pluginRuntime.error.restartTitle"
  case actionFailedMessage = "pluginRuntime.error.message"
}
