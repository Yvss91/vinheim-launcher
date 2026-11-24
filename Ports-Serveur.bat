@echo off
rem Ouvre / ferme les ports des serveurs Vinheim (MAIN et DEV) sur la box.
rem Double-clic = menu. Ou en ligne de commande : Ports-Serveur.bat ouvrir / fermer / etat
rem Marche aussi copie ailleurs (Bureau) : sinon il prend le script du dossier du launcher.
set "SCRIPT=%~dp0Ports-Serveur.ps1"
if not exist "%SCRIPT%" set "SCRIPT=D:\VikingRP\8.Launcher\Ports-Serveur.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %1
if "%~1"=="" pause
