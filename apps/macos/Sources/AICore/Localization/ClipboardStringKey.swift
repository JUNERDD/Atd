/// Clipboard file pickers and the Files & Folders permission guide.
public enum ClipboardStringKey: String, CaseIterable, ShellCatalogKey {
  case allowAppFolder = "clipboard.preview.appFolder.allow"
  case chooseAppFolder = "clipboard.preview.appFolder.choose"
  case wrongAppFolder = "clipboard.preview.appFolder.wrong"
  case chooseOriginal = "clipboard.preview.choose"
  case guideAppHint = "clipboard.preview.guide.appHint"
  case guideConditional = "clipboard.preview.guide.conditional"
  case guideCopyFailed = "clipboard.preview.guide.copyFailed"
  case guideCopyFolder = "clipboard.preview.guide.copyFolder"
  case guideFolderCopied = "clipboard.preview.guide.folderCopied"
  case guideFolderStep = "clipboard.preview.guide.folderStep"
  case guideHint = "clipboard.preview.guide.hint"
  case guideNotSeen = "clipboard.preview.guide.notSeen"
  case guidePersonalApp = "clipboard.preview.guide.personalApp"
  case guideReturn = "clipboard.preview.guide.return"
  case preview = "clipboard.preview.prompt"
}
