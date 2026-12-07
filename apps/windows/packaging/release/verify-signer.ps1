param(
  [Parameter(Mandatory)] [string] $File,
  [string] $Leaf,
  [switch] $Microsoft,
  [switch] $Vendor
)
$ErrorActionPreference = 'Stop'
$resolved = (Resolve-Path -LiteralPath $File).Path
& signtool.exe verify /pa /tw $resolved | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Authenticode policy or timestamp verification failed.' }

$signature = Get-AuthenticodeSignature -LiteralPath $resolved
$cert = $signature.SignerCertificate
if ($signature.Status -ne 'Valid' -or !$cert -or !$signature.TimeStamperCertificate) {
  throw 'The artifact has no trusted timestamped Authenticode signature.'
}

function Get-Sha256($Certificate) {
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Certificate.RawData)).ToLowerInvariant()
}
$sha256 = Get-Sha256 $cert
if ($Leaf -and $Leaf -cne $sha256) {
  throw "The signer changed from the compiler pin ($Leaf -> $sha256). Rebuild and sign the entire release group."
}
if ($Microsoft) {
  if ($cert.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne 'Microsoft Corporation') {
    throw 'The WebView2 bootstrapper is not signed by Microsoft Corporation.'
  }
} elseif (!$Vendor) {
  if ($cert.Subject -cne $env:ATD_AZURE_PUBLISHER_SUBJECT) {
    throw 'The leaf subject differs from the approved Azure publisher.'
  }
  $oids = @($cert.Extensions | Where-Object Oid -ne $null |
    Where-Object { $_.Oid.Value -eq '2.5.29.37' } |
    ForEach-Object { $_.EnhancedKeyUsages | ForEach-Object Value })
  $profile = $env:ATD_AZURE_PROFILE_EKU
  $uniquePublicProfile = '^1\.3\.6\.1\.4\.1\.311\.97\.(?:[2-9]|[1-9][0-9]+)(?:\.(?:0|[1-9][0-9]*))+\z'
  if ($profile -cnotmatch $uniquePublicProfile -or
      $oids -cnotcontains '1.3.6.1.5.5.7.3.3' -or
      $oids -cnotcontains '1.3.6.1.4.1.311.97.1.0' -or $oids -cnotcontains $profile) {
    throw 'The Azure leaf must carry code signing, public trust and the approved unique profile EKUs.'
  }
  $chain = [Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    # Authenticode already checks timestamps and policy. Use the signer certificate
    # validity period here to also identify the approved root of older delta bases.
    $chain.ChainPolicy.VerificationTime = $cert.NotBefore.AddSeconds(1)
    $chain.ChainPolicy.VerificationFlags = 'IgnoreNotTimeValid'
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    $chain.ChainPolicy.ApplicationPolicy.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3')) | Out-Null
    if (!$chain.Build($cert) -or $chain.ChainElements.Count -lt 2 -or
        (Get-Sha256 $chain.ChainElements[-1].Certificate) -cne $env:ATD_AZURE_ROOT_SHA256) {
      throw 'The signature does not chain to the pinned Azure root.'
    }
  } finally {
    $chain.Dispose()
  }
}
[Console]::WriteLine("ATD-Signer-SHA256=$sha256")
