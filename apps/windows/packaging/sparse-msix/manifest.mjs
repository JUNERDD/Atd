import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

export const microsoftPublisher =
  'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
export const developmentPublisher = 'CN=Atd Windows Local Development';
export const releaseToast = 'FEB6A73F-7947-4097-BE7F-4733D934AC88';
export const explorerClass = {
  debug: '872D9514-14D4-417B-9CDF-32A319D16892',
  release: '3083FFF9-D106-4869-85C7-1B93269C07A8',
};
export const widgetClass = {
  debug: 'A317DB19-31BF-43D5-937D-9C155912E151',
  release: '2956CEEA-1326-4800-8DF0-34E03B918F44',
};

function xml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function server(profile, explorer, widgets) {
  const classes = [
    profile === 'release' &&
      `<com:ExeServer Executable="Atd.exe" Arguments="-Embedding" DisplayName="Atd">
        <com:Class Id="${releaseToast}" DisplayName="Atd" />
      </com:ExeServer>`,
    widgets &&
      `<com:ExeServer Executable="Atd.exe" Arguments="--widget-board" DisplayName="Atd">
        <com:Class Id="${widgetClass[profile]}" DisplayName="Atd" />
      </com:ExeServer>`,
    explorer &&
      `<com:SurrogateServer DisplayName="Atd Explorer">
        <com:Class Id="${explorerClass[profile]}" Path="atd_explorer_ext.dll" ThreadingModel="STA" />
      </com:SurrogateServer>`,
  ].filter(Boolean);
  return classes.length
    ? `<com:Extension Category="windows.comServer"><com:ComServer>${classes.join('')}</com:ComServer></com:Extension>`
    : '';
}

function menu(profile) {
  const entries = ['*', 'Directory'].map(
    (type) =>
      `<desktop10:ItemType Type="${type}"><desktop10:Verb Id="AtdAddTo" Clsid="${explorerClass[profile]}" /></desktop10:ItemType>`,
  );
  return `<desktop4:Extension Category="windows.fileExplorerContextMenus">
    <desktop4:FileExplorerContextMenus>${entries.join('')}</desktop4:FileExplorerContextMenus>
  </desktop4:Extension>`;
}

function widgetExtension(profile) {
  return `<uap3:Extension Category="windows.appExtension">
    <uap3:AppExtension Name="com.microsoft.windows.widgets" DisplayName="Atd" Id="AtdWidgets" PublicFolder="Assets">
      <uap3:Properties>
        <WidgetProvider>
          <ProviderIcons><Icon Path="Assets\\Logo.png" /></ProviderIcons>
          <Activation><CreateInstance ClassId="${widgetClass[profile]}" /></Activation>
          <Definitions>
            <Definition Id="AtdWidget" DisplayName="Atd" Description="Atd">
              <Capabilities><Capability><Size Name="small" /></Capability><Capability><Size Name="medium" /></Capability><Capability><Size Name="large" /></Capability></Capabilities>
              <ThemeResources>
                <Icons><Icon Path="Assets\\Logo.png" /></Icons>
                <Screenshots><Screenshot Path="Assets\\WidgetPreview.png" /></Screenshots>
              </ThemeResources>
            </Definition>
          </Definitions>
        </WidgetProvider>
      </uap3:Properties>
    </uap3:AppExtension>
  </uap3:Extension>`;
}

export async function manifest({
  profile,
  publisher,
  arch,
  version,
  explorer = false,
  widgets = false,
  widgetDependency,
}) {
  if (!Object.hasOwn(explorerClass, profile))
    throw new Error('Expected debug or release package profile.');
  if (!['x64', 'arm64'].includes(arch))
    throw new Error('Expected x64 or arm64 package architecture.');
  if (!/^\d{1,5}(\.\d{1,5}){3}$/.test(version) || version.split('.').some((part) => +part > 65535))
    throw new Error('Expected four Windows package version fields.');
  if (!publisher?.trim() || /[\x00-\x1f]/.test(publisher))
    throw new Error('Expected the certificate subject as publisher.');
  if (
    widgets &&
    (!explorer ||
      !widgetDependency ||
      !/^Microsoft\.WindowsAppRuntime\.(?:1\.\d+|2)$/.test(widgetDependency.name) ||
      !/^\d+(\.\d+){3}$/.test(widgetDependency.version) ||
      widgetDependency.arch !== arch ||
      widgetDependency.publisher !== microsoftPublisher)
  )
    throw new Error(
      'The Widgets Board manifest requires a matching Windows App SDK framework dependency.',
    );
  const dependency = widgets
    ? `<PackageDependency Name="${widgetDependency.name}" MinVersion="${widgetDependency.version}" Publisher="${microsoftPublisher}" />`
    : '';
  const toast =
    profile === 'release'
      ? `<desktop:Extension Category="windows.toastNotificationActivation">
      <desktop:ToastNotificationActivation ToastActivatorCLSID="${releaseToast}" />
    </desktop:Extension>`
      : '';
  const extensions = [
    server(profile, explorer, widgets),
    toast,
    explorer && menu(profile),
    widgets && widgetExtension(profile),
  ].filter(Boolean);
  const entries = {
    NAME: profile === 'debug' ? 'com.junerdd.ai.dev' : 'com.junerdd.ai',
    PUBLISHER: xml(publisher),
    DISPLAY: profile === 'debug' ? 'Atd Dev' : 'Atd',
    VERSION: version,
    ARCH: arch,
    WIDGET_DEPENDENCY: dependency,
    MIN_VERSION: explorer ? '10.0.22621.0' : '10.0.19044.0',
    EXTENSIONS: extensions.length ? `<Extensions>${extensions.join('\n')}</Extensions>` : '',
  };
  const template = await readFile(new URL('./AppxManifest.xml.template', import.meta.url), 'utf8');
  return template.replace(/@([A-Z_]+)@/g, (_, name) => entries[name]);
}

export async function stageSparseAssets({ layout, icon, widgets, pickerImage }) {
  if (widgets && !pickerImage)
    throw new Error('Use --picker-preview with the canonical Widgets Board picker PNG.');
  const assets = path.join(layout, 'Assets');
  const preview = path.join(assets, 'WidgetPreview.png');
  await mkdir(assets, { recursive: true });
  await copyFile(icon, path.join(assets, 'Logo.png'));
  if (widgets) await copyFile(pickerImage, preview);
  else await rm(preview, { force: true });
}
