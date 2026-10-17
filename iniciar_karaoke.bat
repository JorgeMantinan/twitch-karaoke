@echo off
title Karaoke Twitch - ceo_dos
cd /d "%~dp0"

if not exist "node_modules" (
  echo Instalando dependencias la primera vez...
  call npm install
  if errorlevel 1 (
    echo ERROR: no se pudo instalar. Revisa que Node.js este instalado.
    pause
    exit /b 1
  )
)

if not exist ".env" (
  echo Creando .env desde .env.example...
  copy ".env.example" ".env" >nul
  echo ATENCION: edita .env y genera tus tokens con:
  echo   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
  echo Pulsa una vez para continuar de todas formas...
  pause
)

echo.
echo Arrancando servidor de karaoke...
echo Panel:   http://localhost:7777/panel
echo Overlay: http://localhost:7777/overlay
echo (Las URLs completas con token estan en la consola y en el panel)
echo.
node src/server.js

echo.
echo El servidor se ha detenido.
pause
