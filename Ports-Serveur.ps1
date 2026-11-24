# Ouvre / ferme les ports du serveur nanos world sur la box (UPnP), sans mot de passe de box.
# Lance par Ports-Serveur.bat. Usage : Ports-Serveur.ps1 [ouvrir|fermer|etat]
param([string]$Action = '')

$Ports = @(
  @{ Port = 7807; Proto = 'TCP' },
  @{ Port = 7807; Proto = 'UDP' },
  @{ Port = 7808; Proto = 'UDP' },
  # Serveur DEV (test)
  @{ Port = 7797; Proto = 'TCP' },
  @{ Port = 7797; Proto = 'UDP' },
  @{ Port = 7798; Proto = 'UDP' }
)

# Adresse du PC sur le reseau local (celle qui sort vers Internet)
function Get-LocalIp {
  $s = New-Object System.Net.Sockets.Socket([System.Net.Sockets.AddressFamily]::InterNetwork, [System.Net.Sockets.SocketType]::Dgram, [System.Net.Sockets.ProtocolType]::Udp)
  try { $s.Connect('8.8.8.8', 53); return $s.LocalEndPoint.Address.ToString() } finally { $s.Close() }
}

# Recherche de la box (SSDP), puis de son service de redirection de ports
function Find-Gateway([string]$localIp) {
  $udp = New-Object System.Net.Sockets.UdpClient((New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Parse($localIp), 0)))
  $udp.Client.ReceiveTimeout = 4000
  $msg = [Text.Encoding]::ASCII.GetBytes("M-SEARCH * HTTP/1.1`r`nHOST: 239.255.255.250:1900`r`nMAN: `"ssdp:discover`"`r`nMX: 2`r`nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1`r`n`r`n")
  [void]$udp.Send($msg, $msg.Length, '239.255.255.250', 1900)
  $location = $null
  try {
    $remote = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
    $reply = [Text.Encoding]::ASCII.GetString($udp.Receive([ref]$remote))
    if ($reply -match '(?im)^LOCATION:\s*(\S+)') { $location = $Matches[1] }
  } catch { } finally { $udp.Close() }
  if (-not $location) { throw "Box introuvable. L'option UPnP de la box est peut-etre desactivee." }

  [xml]$desc = (New-Object System.Net.WebClient).DownloadString($location)
  $base = ([Uri]$location).GetLeftPart([UriPartial]::Authority)
  foreach ($svc in $desc.GetElementsByTagName('service')) {
    if ($svc.serviceType -match 'WAN(IP|PPP)Connection') {
      return @{ Url = $base + $svc.controlURL; Type = $svc.serviceType }
    }
  }
  throw 'La box ne propose pas la redirection de ports UPnP.'
}

function Invoke-Upnp($gw, [string]$name, [object[]]$args2) {
  $body = ($args2 | ForEach-Object { "<$($_[0])>$($_[1])</$($_[0])>" }) -join ''
  $envelope = "<?xml version=`"1.0`"?><s:Envelope xmlns:s=`"http://schemas.xmlsoap.org/soap/envelope/`" s:encodingStyle=`"http://schemas.xmlsoap.org/soap/encoding/`"><s:Body><u:$name xmlns:u=`"$($gw.Type)`">$body</u:$name></s:Body></s:Envelope>"
  $wc = New-Object System.Net.WebClient
  $wc.Headers.Add('Content-Type', 'text/xml; charset="utf-8"')
  $wc.Headers.Add('SOAPAction', "`"$($gw.Type)#$name`"")
  try { return @{ Ok = $true; Text = $wc.UploadString($gw.Url, $envelope) } }
  catch { return @{ Ok = $false; Text = $_.Exception.Message } }
}

function Show-State($gw) {
  foreach ($p in $Ports) {
    $r = Invoke-Upnp $gw 'GetSpecificPortMappingEntry' @(@('NewRemoteHost', ''), @('NewExternalPort', $p.Port), @('NewProtocol', $p.Proto))
    if ($r.Ok -and $r.Text -match '<NewInternalClient>([^<]*)') { Write-Host ("  {0} {1} : OUVERT vers {2}" -f $p.Port, $p.Proto, $Matches[1]) -ForegroundColor Green }
    else { Write-Host ("  {0} {1} : ferme" -f $p.Port, $p.Proto) -ForegroundColor DarkGray }
  }
}

try {
  if (-not $Action) {
    Write-Host ''
    Write-Host '  Ports des serveurs Vinheim : MAIN (7807 TCP+UDP, 7808 UDP) et DEV (7797 TCP+UDP, 7798 UDP)'
    Write-Host '  1 = Ouvrir   2 = Fermer   3 = Voir l''etat'
    $Action = @{ '1' = 'ouvrir'; '2' = 'fermer'; '3' = 'etat' }[(Read-Host '  Ton choix')]
    if (-not $Action) { throw 'Choix inconnu.' }
  }
  $ip = Get-LocalIp
  $gw = Find-Gateway $ip
  Write-Host "  PC : $ip"

  if ($Action -eq 'ouvrir') {
    foreach ($p in $Ports) {
      # On retire d'abord une ancienne regle (ex. vers une autre adresse du PC)
      [void](Invoke-Upnp $gw 'DeletePortMapping' @(@('NewRemoteHost', ''), @('NewExternalPort', $p.Port), @('NewProtocol', $p.Proto)))
      $r = Invoke-Upnp $gw 'AddPortMapping' @(@('NewRemoteHost', ''), @('NewExternalPort', $p.Port), @('NewProtocol', $p.Proto), @('NewInternalPort', $p.Port), @('NewInternalClient', $ip), @('NewEnabled', 1), @('NewPortMappingDescription', "Vinheim nanos $($p.Proto) $($p.Port)"), @('NewLeaseDuration', 0))
      if (-not $r.Ok) { Write-Host "  Echec $($p.Port) $($p.Proto) : $($r.Text)" -ForegroundColor Red }
    }
  } elseif ($Action -eq 'fermer') {
    foreach ($p in $Ports) { [void](Invoke-Upnp $gw 'DeletePortMapping' @(@('NewRemoteHost', ''), @('NewExternalPort', $p.Port), @('NewProtocol', $p.Proto))) }
  } elseif ($Action -ne 'etat') { throw "Action inconnue : $Action (ouvrir, fermer ou etat)" }

  Show-State $gw
  if ($Action -eq 'ouvrir') {
    $rules = @(Get-NetFirewallRule -DisplayName 'Vinheim nanos*' -ErrorAction SilentlyContinue)
    if ($rules.Count -lt 4) { Write-Host '  Attention : regles du pare-feu Windows absentes (demande a Claude de les recreer).' -ForegroundColor Yellow }
  }
  exit 0
} catch {
  Write-Host "  Erreur : $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
