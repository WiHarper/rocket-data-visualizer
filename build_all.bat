@echo off
rem Rebuild the synthetic flight bundle (flights\synthetic.js) from data\synthetic\.
rem   build_all.bat            rebuild the bundle (fast)
rem   build_all.bat regen      also regenerate the synthetic flight data
setlocal
set "PY=C:\Program Files\KiCad\10.0\bin\python.exe"
cd /d "%~dp0"
if /i "%~1"=="regen" (
  "%PY%" prep\make_synthetic.py data\synthetic || exit /b 1
)
"%PY%" prep\build.py data\synthetic
