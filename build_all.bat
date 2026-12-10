@echo off
rem Rebuild every flight bundle in flights\ from the CSV folders in data\.
rem   build_all.bat            rebuild bundles from data\*\ (fast)
rem   build_all.bat regen      also re-import the L1 log and regenerate the synthetic flight
setlocal
set "PY=C:\Program Files\KiCad\10.0\bin\python.exe"
cd /d "%~dp0"
if /i "%~1"=="regen" (
  "%PY%" prep\import_l1.py "%USERPROFILE%\Documents\Archive 11.23.2026\L1 Avionics\FLIGHT.CSV" data\l1 || exit /b 1
  "%PY%" prep\make_synthetic.py data\synthetic || exit /b 1
)
"%PY%" prep\build.py data
