@echo off
chcp 65001 >nul
title StockSys - Mostrador y Stock

echo ========================================
echo   StockSys - Iniciando servidor local
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] No se encontro Node.js instalado.
  echo Instala Node.js 22 LTS desde https://nodejs.org y volve a intentar.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Instalando dependencias del servidor...
  call npm install
)

if not exist "client\dist\index.html" (
  if not exist "client\node_modules" (
    echo Instalando dependencias de la interfaz...
    call npm --prefix client install
  )
  echo Compilando interfaz web...
  call npm run build
)

echo.
echo Abriendo StockSys en http://localhost:3456 ...
start "" http://localhost:3456
node server/index.js
pause
