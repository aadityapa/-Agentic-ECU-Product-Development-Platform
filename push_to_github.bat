@echo off
setlocal
rem Pushes the branch that is checked out in this folder (main, normally) to the
rem same branch on GitHub. It fetches first, stops if GitHub has commits this
rem folder does not have, and never force-pushes. It commits nothing: commit your
rem work first. Deploying to AWS is a separate step (sudo karnex-pull on EC2).
rem
rem   push_to_github.bat                pushes the checked-out branch
rem   push_to_github.bat other-branch   pushes that branch instead

cd /d "%~dp0"
set "REPO=https://github.com/aadityapa/-Agentic-ECU-Product-Development-Platform.git"

where git >nul 2>nul || (echo Git is not installed. Install it from https://git-scm.com and run this again. & goto :end)
if not exist .git (echo This folder is not a git repository. & goto :end)
git remote get-url origin >nul 2>nul || git remote add origin %REPO%

set "BRANCH=%~1"
if "%BRANCH%"=="" for /f "delims=" %%b in ('git branch --show-current') do set "BRANCH=%%b"
if "%BRANCH%"=="" (echo No branch is checked out here. Run: git checkout main & goto :end)
git rev-parse --verify --quiet "refs/heads/%BRANCH%" >nul || (echo Branch %BRANCH% does not exist here. & goto :end)

echo Branch: %BRANCH%
for /f %%n in ('git status --porcelain ^| find /c /v ""') do if not "%%n"=="0" echo Note: %%n changed file^(s^) here are not committed and will not be pushed.

echo Fetching GitHub...
git fetch origin || (echo Could not reach GitHub. Check the network and sign-in, then run this again. & goto :end)

git rev-parse --verify --quiet "refs/remotes/origin/%BRANCH%" >nul
if errorlevel 1 goto :show

set "BEHIND=0"
for /f %%n in ('git rev-list --count "refs/heads/%BRANCH%..refs/remotes/origin/%BRANCH%"') do set "BEHIND=%%n"
if not "%BEHIND%"=="0" (
  echo.
  echo GitHub's %BRANCH% has %BEHIND% commit^(s^) that this folder does not have:
  git log --oneline "refs/heads/%BRANCH%..refs/remotes/origin/%BRANCH%"
  echo.
  echo Run "git pull origin %BRANCH%" here first, then run this again. Nothing was pushed.
  goto :end
)

set "AHEAD=0"
for /f %%n in ('git rev-list --count "refs/remotes/origin/%BRANCH%..refs/heads/%BRANCH%"') do set "AHEAD=%%n"
if "%AHEAD%"=="0" (echo GitHub's %BRANCH% is already up to date. Nothing to push. & goto :end)

:show
echo.
echo ---- Commits that will go to %BRANCH% on GitHub ----
git rev-parse --verify --quiet "refs/remotes/origin/%BRANCH%" >nul && git log --oneline "refs/remotes/origin/%BRANCH%..refs/heads/%BRANCH%" || git log --oneline -10 "refs/heads/%BRANCH%"
echo ----------------------------------------------------
echo Press a key to push, or close this window to stop.
pause >nul

git push -u origin "refs/heads/%BRANCH%:refs/heads/%BRANCH%" || (echo Push failed. Nothing was changed on GitHub. & goto :end)
echo.
for /f %%h in ('git rev-parse --short "refs/heads/%BRANCH%"') do echo Pushed. %BRANCH% on GitHub is now %%h
echo Not deployed. On AWS run: sudo karnex-pull

:end
echo.
pause
endlocal
