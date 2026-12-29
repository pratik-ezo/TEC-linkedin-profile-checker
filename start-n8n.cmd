@echo off
cd /d "%~dp0"
set N8N_HOST=127.0.0.1
set GENERIC_TIMEZONE=Asia/Kolkata
set N8N_LISTEN_ADDRESS=127.0.0.1
where n8n >nul 2>nul
if errorlevel 1 (call npx --yes n8n) else (call n8n start)
pause
