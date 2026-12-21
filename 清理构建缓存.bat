@echo off
chcp 65001 >nul 2>&1
title XianYu Music Desktop - Cache Clean

echo ============================================
echo   XianYu Music Desktop - Cache Clean
echo ============================================
echo.

:: [1/6] Clean Rust build caches (main + submodule targets)
set "RUST_CLEANED=0"
if exist "%~dp0src-tauri\target" (
    echo [1/6] Removing Rust build cache: src-tauri\target ...
    rmdir /s /q "%~dp0src-tauri\target"
    set "RUST_CLEANED=1"
)
if exist "%~dp0src-tauri\core\target" (
    echo [1/6] Removing Core submodule cache: src-tauri\core\target ...
    rmdir /s /q "%~dp0src-tauri\core\target"
    set "RUST_CLEANED=1"
)
if exist "%~dp0src-tauri\core\target_check" (
    echo [1/6] Removing Core check cache: src-tauri\core\target_check ...
    rmdir /s /q "%~dp0src-tauri\core\target_check"
    set "RUST_CLEANED=1"
)
if exist "%~dp0src-tauri\vendor\truce-rack\target" (
    echo [1/6] Removing truce-rack vendor cache: src-tauri\vendor\truce-rack\target ...
    rmdir /s /q "%~dp0src-tauri\vendor\truce-rack\target"
    set "RUST_CLEANED=1"
)
if "%RUST_CLEANED%"=="0" echo [1/6] No Rust target cache, skip
echo.

:: [2/6] Clean Vite build outputs (dist / dist-ssr)
set "DIST_CLEANED=0"
if exist "%~dp0dist" (
    echo [2/6] Removing Vite build output: dist ...
    rmdir /s /q "%~dp0dist"
    set "DIST_CLEANED=1"
)
if exist "%~dp0dist-ssr" (
    echo [2/6] Removing Vite SSR build output: dist-ssr ...
    rmdir /s /q "%~dp0dist-ssr"
    set "DIST_CLEANED=1"
)
if "%DIST_CLEANED%"=="0" echo [2/6] No Vite build output, skip
echo.

:: [3/6] Clean frontend tool caches (Vite/Vue-tsc/Vitest/ESLint)
set "FRONTEND_CLEANED=0"
for %%N in (.vite .vite-temp .cache .vue-global-types) do (
    if exist "%~dp0node_modules\%%N" (
        echo [3/6] Removing frontend cache: node_modules\%%N ...
        rmdir /s /q "%~dp0node_modules\%%N"
        set "FRONTEND_CLEANED=1"
    )
)
if exist "%~dp0coverage" (
    echo [3/6] Removing coverage output: coverage ...
    rmdir /s /q "%~dp0coverage"
    set "FRONTEND_CLEANED=1"
)
if exist "%~dp0.eslintcache" (
    echo [3/6] Removing ESLint cache: .eslintcache ...
    del /q "%~dp0.eslintcache"
    set "FRONTEND_CLEANED=1"
)
if "%FRONTEND_CLEANED%"=="0" echo [3/6] No frontend tool cache, skip
echo.

:: [4/7] Clean local build workspaces (FFmpeg sidecar / AppImage tooling)
set "WORKSPACE_CLEANED=0"
for %%D in (src build build-arm64 out out-arm64 toolchain) do (
    if exist "%~dp0scripts\ffmpeg\%%D" (
        echo [4/7] Removing FFmpeg build workspace: scripts\ffmpeg\%%D ...
        rmdir /s /q "%~dp0scripts\ffmpeg\%%D"
        set "WORKSPACE_CLEANED=1"
    )
)
if exist "%~dp0tools\appimage" (
    echo [4/7] Removing AppImage tooling cache: tools\appimage ...
    rmdir /s /q "%~dp0tools\appimage"
    set "WORKSPACE_CLEANED=1"
)
if "%WORKSPACE_CLEANED%"=="0" echo [4/7] No local build workspace cache, skip
echo.

:: [5/7] Clean Tauri generated schema cache (gen\windows is tracked and kept)
if exist "%~dp0src-tauri\gen\schemas" (
    echo [5/7] Removing Tauri generated schemas: src-tauri\gen\schemas ...
    rmdir /s /q "%~dp0src-tauri\gen\schemas"
) else (
    echo [5/7] No Tauri generated schemas, skip
)
echo.

:: [6/7] Clean TypeScript incremental caches (tsconfig*.tsbuildinfo)
set "TS_CLEANED=0"
for %%F in ("%~dp0tsconfig*.tsbuildinfo") do (
    if exist "%%~F" (
        echo [6/7] Removing TypeScript incremental cache: %%~nxF ...
        del /q "%%~F"
        set "TS_CLEANED=1"
    )
)
if "%TS_CLEANED%"=="0" echo [6/7] No tsbuildinfo, skip
echo.

:: [7/7] Clean npm cache
echo [7/7] Cleaning npm cache...
call npm cache clean --force >nul 2>&1
echo       Done
echo.

echo ============================================
echo   Cache cleaned! Run npm run tauri:dev to rebuild.
echo   Kept: releases\, src-tauri\gen\windows\, vendor source, .git
echo ============================================
echo.
pause
