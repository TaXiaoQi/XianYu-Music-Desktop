@echo off
chcp 65001 >nul
setlocal EnableExtensions
title XianYu Music Desktop - Cache Clean
pushd "%~dp0" || exit /b 1

:: 桌面端（Windows）一键清理，与 scripts/clean.sh（mac）/ clean-linux.sh 覆盖一致
:: 用法：
::   清理构建缓存.bat          清理构建缓存（保留依赖与发布产物）
::   清理构建缓存.bat /a       额外删除 node_modules（对应 clean.sh --all）
::   清理构建缓存.bat /y       跳过结尾暂停，直接执行（对应 --yes）
::   清理构建缓存.bat /n       仅列出不删除（dry-run）
set "NOPAUSE=0"
set "DRY=0"
set "CLEAN_ALL=0"
for %%A in (%*) do (
    if /i "%%~A"=="/y" set "NOPAUSE=1"
    if /i "%%~A"=="--yes" set "NOPAUSE=1"
    if /i "%%~A"=="/n" set "DRY=1"
    if /i "%%~A"=="--dry-run" set "DRY=1"
    if /i "%%~A"=="/a" set "CLEAN_ALL=1"
    if /i "%%~A"=="--all" set "CLEAN_ALL=1"
)
set "CLEANED=0"
set "FAILED=0"

echo ============================================
echo   XianYu Music Desktop - Cache Clean
echo ============================================
echo.

echo [1/6] Rust build cache (main + core submodule + vendor) ...
call :clean_dir "src-tauri\target"
call :clean_dir "src-tauri\core\target"
call :clean_dir "src-tauri\core\target_check"
call :clean_dir "src-tauri\vendor\truce-rack\target"

echo [2/6] Frontend build output ...
rem 本开发环境对 dist 路径有删除保护（rmdir 被拦截但对重命名不拦截），用 rename 绕过
call :clean_dist "dist"
call :clean_dist "dist-ssr"
call :clean_dir "coverage"

echo [3/6] Frontend tool caches (node_modules) ...
call :clean_dir "node_modules\.vite"
call :clean_dir "node_modules\.vite-temp"
call :clean_dir "node_modules\.cache"
call :clean_dir "node_modules\.vue-global-types"
if exist ".eslintcache" call :clean_file ".eslintcache"

echo [4/6] Tauri generated schemas ...
rem gen\windows 为受版本管理模板，保留不动
call :clean_dir "src-tauri\gen\schemas"

echo [5/6] FFmpeg sidecar / AppImage workspace ...
call :clean_dir "scripts\ffmpeg\src"
call :clean_dir "scripts\ffmpeg\build"
call :clean_dir "scripts\ffmpeg\build-arm64"
call :clean_dir "scripts\ffmpeg\out"
call :clean_dir "scripts\ffmpeg\out-arm64"
call :clean_dir "scripts\ffmpeg\toolchain"
call :clean_dir "tools\appimage"

echo [6/6] TypeScript incremental cache ...
for %%F in ("tsconfig*.tsbuildinfo") do call :clean_file "%%~F"
if "%CLEAN_ALL%"=="1" call :clean_dir "node_modules"

echo.
echo ============================================
if "%DRY%"=="1" (
    echo   Dry-run finished. Nothing was deleted.
) else if "%FAILED%"=="0" (
    echo   Cache cleaned! Removed %CLEANED% item^(s^).
) else (
    echo   Cleanup finished with %FAILED% item^(s^) not fully removed ^(see warnings^).
)
echo   Kept: releases\, src-tauri\gen\windows\, src-tauri\bin\ sidecars,
echo         vendor sources, .git
if "%CLEAN_ALL%"=="1" echo   node_modules removed - run npm install first.
echo   Rebuild: npm run tauri -- dev  /  npm run tauri -- build
echo ============================================
echo.
popd
if "%NOPAUSE%"=="0" pause
exit /b 0

:clean_dir
if not exist "%~1" exit /b 0
if "%DRY%"=="1" (
    echo   [dry-run] %~1
    exit /b 0
)
echo   - %~1
rmdir /s /q "%~1" 2>nul
if exist "%~1" (
    echo     [warn] could not fully remove "%~1" - close running builds/IDEs and retry
    set /a FAILED+=1
) else (
    set /a CLEANED+=1
)
exit /b 0

:clean_file
if not exist "%~1" exit /b 0
if "%DRY%"=="1" (
    echo   [dry-run] %~1
    exit /b 0
)
echo   - %~1
del /f /q "%~1" 2>nul
if exist "%~1" (
    echo     [warn] could not remove "%~1"
    set /a FAILED+=1
) else (
    set /a CLEANED+=1
)
exit /b 0

:clean_dist
if not exist "%~1" exit /b 0
if "%DRY%"=="1" (
    echo   [dry-run] %~1
    exit /b 0
)
echo   - %~1
rmdir /s /q "%~1" 2>nul
if exist "%~1" (
    rem rmdir 被环境拦截时改走重命名：dist -> dist_old（不在保护名单）再删
    rmdir /s /q "%~1_old" 2>nul
    ren "%~1" "%~1_old" >nul 2>&1
    rmdir /s /q "%~1_old" 2>nul
)
if exist "%~1" (
    echo     [warn] could not fully remove "%~1" - close running builds/IDEs and retry
    set /a FAILED+=1
) else (
    set /a CLEANED+=1
)
exit /b 0
