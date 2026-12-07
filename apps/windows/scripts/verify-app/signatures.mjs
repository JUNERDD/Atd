import path from 'node:path';
import { native, powershell, sdkTool } from './native.mjs';

const probeSignatures = String.raw`
  $files = ConvertFrom-Json $env:ATD_VERIFY_SIGNATURE_FILES
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $items = @(foreach ($file in $files) {
      $sig = Get-AuthenticodeSignature -LiteralPath $file
      $cert = $sig.SignerCertificate
      if ($sig.Status -ne 'Valid' -or !$cert) {
        throw ('Invalid Authenticode signature on ' + $file + ': ' + $sig.Status + ' ' + $sig.StatusMessage)
      }
      [ordered]@{
        file = $file;
        subject = $cert.Subject;
        leaf = [BitConverter]::ToString($sha.ComputeHash($cert.RawData)).Replace('-', '').ToLowerInvariant();
        timestamp = $null -ne $sig.TimeStamperCertificate;
      }
    })
    ConvertTo-Json -InputObject $items -Compress
  } finally { $sha.Dispose() }
`;

export async function checkSignatures({ product, vendor, other, signer, flavor, env }) {
  const files = [...new Set([...product, ...vendor, ...other])];
  const signTool = await sdkTool('signtool.exe');
  for (const file of files) {
    const flags = flavor === 'release' ? ['/pa', '/tw'] : ['/pa'];
    native(signTool, ['verify', ...flags, file], env);
  }
  const checked = JSON.parse(
    powershell(probeSignatures, env, {
      ATD_VERIFY_SIGNATURE_FILES: JSON.stringify(files),
    }),
  );
  for (const record of checked) {
    if (product.includes(record.file) && record.leaf !== signer)
      throw new Error(`${record.file} has the wrong signing leaf: ${record.leaf}.`);
    if (flavor === 'release' && !record.timestamp)
      throw new Error(`${record.file} has no Authenticode timestamp.`);
    if (
      path.basename(record.file) === 'MicrosoftEdgeWebview2Setup.exe' &&
      !record.subject.split(', ').includes('O=Microsoft Corporation')
    )
      throw new Error('The WebView2 bootstrapper does not have the Microsoft publisher.');
  }
  console.log(
    `Verified Authenticode for ${checked.length} PE/MSIX files; ${product.length} use the required product leaf.`,
  );
  return checked.find((record) => record.file === product[0]).subject;
}
