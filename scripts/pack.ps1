# SideTick 绿色版打包脚本
# 用法：npm run pack
# 产物：dist\SideTick-win32-x64\SideTick.exe（免安装，双击即用）
#
# 体积构成里 Electron 运行时占绝对大头（SideTick.exe ~239MB），能砍的只有两类：
#   1. locales\*.pak —— 55 种语言各占一点，合计约 49MB，只留中文和英文
#   2. 运行时用不到的文件 —— docs/scripts 不进包、清掉 debug.log
# 应用代码本身（src + renderer）只有 2MB，再怎么压也省不出量级，不做无意义的拆包。

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = "$root\dist"
$out  = "$dist\SideTick-win32-x64"
$electronDist = "$root\node_modules\electron\dist"

if (-not (Test-Path -LiteralPath $electronDist)) {
  throw "未找到 Electron 运行时：$electronDist，请先执行 npm install"
}

if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
New-Item -ItemType Directory -Path $out -Force | Out-Null

# 1. Electron 运行时
Copy-Item -Path "$electronDist\*" -Destination $out -Recurse -Force
$sizeRaw = (Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB

# 2. 应用代码：只有 src / renderer 是运行期需要的，文档和脚本不进包
$app = "$out\resources\app"
New-Item -ItemType Directory -Path $app -Force | Out-Null
foreach ($item in @('src', 'renderer')) {
  $srcPath = "$root\$item"
  if (Test-Path -LiteralPath $srcPath) {
    Copy-Item -LiteralPath $srcPath -Destination "$app\$item" -Recurse -Force
  }
}
Copy-Item -LiteralPath "$root\package.json" -Destination "$app\package.json" -Force

# 3. 语言包只留 zh-CN / en-US（其余 53 种删掉，约省 47MB）
$locales = "$out\locales"
if (Test-Path -LiteralPath $locales) {
  Get-ChildItem -LiteralPath $locales -File |
    Where-Object { $_.Name -notin @('zh-CN.pak', 'en-US.pak') } |
    Remove-Item -Force
}

# 4. 清掉官方 demo 包与调试残留，改主程序名
$defaultAsar = "$out\resources\default_app.asar"
if (Test-Path -LiteralPath $defaultAsar) { Remove-Item -LiteralPath $defaultAsar -Force }
foreach ($junk in @('debug.log', 'LICENSE.electron.txt')) {
  $p = "$out\$junk"
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
}

$exeOld = "$out\electron.exe"
$exeNew = "$out\SideTick.exe"
if (Test-Path -LiteralPath $exeOld) { Move-Item -LiteralPath $exeOld -Destination $exeNew -Force }

$sizeFinal = (Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
Write-Output ("打包完成：{0}" -f $exeNew)
Write-Output ("目录体积：{0:N0} MB（裁剪前 {1:N0} MB，省 {2:N0} MB）" -f $sizeFinal, $sizeRaw, ($sizeRaw - $sizeFinal))
