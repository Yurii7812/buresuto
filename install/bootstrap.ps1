# BURESUTO を 1 行で入れる・最新にする(Windows 10 / 11)。PowerShell に貼る:
#   irm https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.ps1 | iex
# Releases のいちばん新しい完成品(BURESUTO-Setup-版.exe)を落として、そのまま入れる(確認の画面は出さない)。
# この形で落とした物には「インターネットから来た」印が付かないので、「PC が保護されました」も出ない。入れたあとは自動で更新する
$ErrorActionPreference = 'Stop'
$repo = if ($env:BURESUTO_GH) { $env:BURESUTO_GH } else { 'Yurii7812/buresuto' }
# いちばん新しい版の番号は、Releases の latest の転送先から読む(GitHub の API は問い合わせが多いと断られるので使わない)
$r = Invoke-WebRequest -Uri "https://github.com/$repo/releases/latest" -UseBasicParsing -Method Head
$final = if ($r.BaseResponse.RequestMessage) { $r.BaseResponse.RequestMessage.RequestUri.AbsoluteUri } else { $r.BaseResponse.ResponseUri.AbsoluteUri }
$tag = ($final -split '/tag/')[-1]
if ($tag -notmatch '^v\d') { throw 'いちばん新しい版が分かりません' }
$ProgressPreference = 'SilentlyContinue'
$appName = 'BURESUTO'
$name = "$appName-Setup-$($tag.Substring(1)).exe"
$releaseUrl = "https://github.com/$repo/releases/download/$tag"
try {
    Invoke-WebRequest -Uri "$releaseUrl/$name" -UseBasicParsing -Method Head | Out-Null
} catch {
    if ([int]$_.Exception.Response.StatusCode -ne 404) { throw }
    $appName = 'BRESUTO'
    $name = "$appName-Setup-$($tag.Substring(1)).exe"
}
$exe = Join-Path $env:TEMP $name
Write-Host "取得しています: $name"
Invoke-WebRequest -Uri "$releaseUrl/$name" -OutFile $exe -UseBasicParsing
if (Get-Process -Name 'BURESUTO','BRESUTO' -ErrorAction SilentlyContinue) { throw 'BURESUTO が動いています。閉じてから、もう一度実行してください' }
Write-Host '入れています…'
Start-Process -FilePath $exe -ArgumentList '/S' -Wait
Remove-Item $exe -ErrorAction SilentlyContinue
Write-Host "入れました: $appName $tag(スタートメニューとデスクトップの $appName から開けます)。新しい版は自動で入れ替わります"
