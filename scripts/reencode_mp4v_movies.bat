@echo off
rem Re-encodes the MPEG-4 Part 2 videos Roam found (480p movie parts and extras) to H.264/AAC, one movie at a time, with
rem reencode_mp4v.py (keep the two files in the same folder). Chrome, Edge and Firefox show no picture for MPEG-4 Part 2.
rem
rem Needs Python ("py") and ffmpeg on PATH:   winget install Python.Python.3.13   and   winget install Gyan.FFmpeg
rem
rem   reencode_mp4v_movies.bat --dry-run     says what it would do, changes nothing (do this first)
rem   reencode_mp4v_movies.bat               does it
rem
rem Anything after the batch file's name is passed on to the script (--dry-run, --crf 20, --tmp D:\scratch ...). A movie's parts are
rem named together because they are joined into one file. Files are found by name anywhere under the movie's folder (its extras
rem subfolders included; --in limits the search to that movie's folder, "<Title> (<Year>)*"); a name that isn't there is reported. When it has finished, scan Movies in Roam.

setlocal
set "MOVIES=B:\Box\Box\Media\Libraries\Movies"
set "SCRIPT=%~dp0reencode_mp4v.py"
set "FAILED=0"

if not exist "%SCRIPT%" (
  echo Can't find %SCRIPT% - keep this batch file in the same folder as reencode_mp4v.py.
  exit /b 2
)
if not exist "%MOVIES%" (
  echo Can't find %MOVIES% - is Box Drive running?
  exit /b 2
)

echo.
echo ===== Cars 3 (2017) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Cars 3 (2017)*" ^
  --name "Cars 3 (2017) - 480p - pt1.mp4" ^
  --name "Cars 3 (2017) - 480p - pt2.mp4" ^
  --name "Cars 3 (2017) - 480p - pt3.mp4" ^
  --name "Cars 3 (2017) - 480p - pt4.mp4" ^
  --name "Lou-short.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Finding Dory (2016) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Finding Dory (2016)*" ^
  --name "Finding Dory (2016) - 480p - pt1.mp4" ^
  --name "Finding Dory (2016) - 480p - pt2.mp4" ^
  --name "Finding Dory (2016) - 480p - pt3.mp4" ^
  --name "Finding Dory (2016) - 480p - pt4.mp4" ^
  --name "Piper-short.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Frozen II (2019) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Frozen II (2019)*" ^
  --name "Frozen II (2019) - 480p - pt1.mp4" ^
  --name "Frozen II (2019) - 480p - pt2.mp4" ^
  --name "Frozen II (2019) - 480p - pt3.mp4" ^
  --name "Frozen II (2019) - 480p - pt4.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== How to Train Your Dragon (2010) =====
py "%SCRIPT%" "%MOVIES%" %* --in "How to Train Your Dragon (2010)*" ^
  --name "Book of Dragons-short.mp4" ^
  --name "How to Find Your Dragon-featurette.mp4" ^
  --name "How to Train Your Dragon Live Spectacular World Tour Sneak Peek-other.mp4" ^
  --name "Legend of the BoneKnapper Dragon-short.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== How to Train Your Dragon The Hidden World (2019) =====
py "%SCRIPT%" "%MOVIES%" %* --in "How to Train Your Dragon The Hidden World (2019)*" ^
  --name "How to Train Your Dragon The Hidden World (2019) - 480p - pt1.mp4" ^
  --name "How to Train Your Dragon The Hidden World (2019) - 480p - pt2.mp4" ^
  --name "How to Train Your Dragon The Hidden World (2019) - 480p - pt3.mp4" ^
  --name "Alternate Opening-deleted.mp4" ^
  --name "Animating Dragons-behindthescenes.mp4" ^
  --name "Automatic Tail-deleted.mp4" ^
  --name "Behind the Scenes 2-behindthescenes.mp4" ^
  --name "Bilby-short.mp4" ^
  --name "Bird Karma-short.mp4" ^
  --name "Character Development-behindthescenes.mp4" ^
  --name "Expanding the Wonder-behindthescenes.mp4" ^
  --name "New Berk-scene.mp4" ^
  --name "New Dragons-other.mp4" ^
  --name "Protector vs. Captor-deleted.mp4" ^
  --name "Spy Mission-deleted.mp4" ^
  --name "Storyboard - Dragon Love Nest-other.mp4" ^
  --name "Storyboard 2-other.mp4" ^
  --name "The Journal of Hiccup - Friend vs Food-short.mp4" ^
  --name "Your Responsibility-deleted.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Mulan (1998) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Mulan (1998)*" ^
  --name "Behind the Scenes-behindthescenes.mp4" ^
  --name "History of China-featurette.mp4" ^
  --name "Let's Get Down to Business (Chinese) - Jackie Chan-other.mp4" ^
  --name "Storyboard - Keep 'em Guessing-behindthescenes.mp4" ^
  --name "Storyboard - Matchmaking-behindthescenes.mp4" ^
  --name "Storyboard - Mulan-behindthescenes.mp4" ^
  --name "Storyboard - Mushu-behindthescenes.mp4" ^
  --name "Storyboard - Opening - The Emperor's Dream-behindthescenes.mp4" ^
  --name "Storyboard - Shan Yu-behindthescenes.mp4" ^
  --name "The Prologue Chronicle-behindthescenes.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Nanny McPhee (2006) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Nanny McPhee (2006)*" ^
  --name "Nanny McPhee (2006) - 480p - pt1.mp4" ^
  --name "Nanny McPhee (2006) - 480p - pt2.mp4" ^
  --name "Nanny McPhee (2006) - 480p - pt3.mp4" ^
  --name "Nanny McPhee (2006) - 480p - pt4.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Nanny McPhee Returns (2010) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Nanny McPhee Returns (2010)*" ^
  --name "Nanny McPhee Returns (2010) - 480p - pt1.mp4" ^
  --name "Nanny McPhee Returns (2010) - 480p - pt2.mp4" ^
  --name "Nanny McPhee Returns (2010) - 480p - pt3.mp4" ^
  --name "Nanny McPhee Returns (2010) - 480p - pt4.mp4" ^
  --name "Behind The Scenes-behindthescenes.mp4" ^
  --name "Deleted Scenes-deleted.mp4" ^
  --name "Trailer-trailer.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Onward (2020) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Onward (2020)*" ^
  --name "Onward (2020) - 480p - pt1.mp4" ^
  --name "Onward (2020) - 480p - pt2.mp4" ^
  --name "Onward (2020) - 480p - pt3.mp4" ^
  --name "Onward (2020) - 480p - pt4.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== PAW Patrol Sea Patrol (2018) =====
py "%SCRIPT%" "%MOVIES%" %* --in "PAW Patrol Sea Patrol (2018)*" ^
  --name "PAW Patrol Sea Patrol (2018) - 480p - pt1.mp4" ^
  --name "PAW Patrol Sea Patrol (2018) - 480p - pt2.mp4" ^
  --name "PAW Patrol Sea Patrol (2018) - 480p - pt3.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== Ralph Breaks the Internet (2018) =====
py "%SCRIPT%" "%MOVIES%" %* --in "Ralph Breaks the Internet (2018)*" ^
  --name "Ralph Breaks the Internet (2018) - 480p - pt1.mp4" ^
  --name "Ralph Breaks the Internet (2018) - 480p - pt2.mp4" ^
  --name "Ralph Breaks the Internet (2018) - 480p - pt3.mp4" ^
  --name "Ralph Breaks the Internet (2018) - 480p - pt4.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== The Lord of the Rings The Fellowship of the Ring (2001) =====
py "%SCRIPT%" "%MOVIES%" %* --in "The Lord of the Rings The Fellowship of the Ring (2001)*" ^
  --name "The Lord of the Rings The Fellowship of the Ring (2001) - 480p - pt1.mp4" ^
  --name "The Lord of the Rings The Fellowship of the Ring (2001) - 480p - pt2.mp4" ^
  --name "The Lord of the Rings The Fellowship of the Ring (2001) - 480p - pt3.mp4" ^
  --name "The Lord of the Rings The Fellowship of the Ring (2001) - 480p - pt4.mp4" ^
  --name "The Lord of the Rings The Fellowship of the Ring (2001) - 480p - pt5.mp4" ^
  --name "A Passage to Middle-earth-behindthescenes.mp4" ^
  --name "Believing the World of Bree-featurette.mp4" ^
  --name "Finding Hobbiton-featurette.mp4" ^
  --name "Hobbiton Comes Alive-featurette.mp4" ^
  --name "Inside Look - Extended Edition-behindthescenes.mp4" ^
  --name "Languages of Middle-earth-featuretee.mp4" ^
  --name "Languages of Middle-earth-featurette.mp4" ^
  --name "May It Be - Enya-other.mp4" ^
  --name "Music of Middle-earth-featurette.mp4" ^
  --name "Orlando Bloom-behindthescenes.mp4" ^
  --name "Preview of The Two Towers-behindthescenes.mp4" ^
  --name "Quest for the Ring-other.mp4" ^
  --name "Ringwraiths - The Fallen Kings-featurette.mp4" ^
  --name "Rivendell - The Elven Refuge-featurette.mp4" ^
  --name "The Two Towers Video Game Trailer-trailer.mp4" ^
  --name "Theatrical Trailer-trailer.mp4" ^
  --name "TV Spot 1-trailer.mp4" ^
  --name "TV Spot 2-trailer.mp4" ^
  --name "Weathertop - The Windy Hill-behindthescenes.mp4" ^
  --name "Welcome to Middle-earth-behindthescenes.mp4"
if errorlevel 1 set "FAILED=1"

echo.
echo ===== The Lord of the Rings The Two Towers (2002) =====
py "%SCRIPT%" "%MOVIES%" %* --in "The Lord of the Rings The Two Towers (2002)*" ^
  --name "Arms and Armor-featurette.mp4" ^
  --name "Bringing Gollum to Life-featurette.mp4" ^
  --name "Creature of Middle-earth-featurette.mp4" ^
  --name "Designing the Sounds of Middle-earth-featurette.mp4" ^
  --name "Edoras - The Rohan Capital-featurette.mp4" ^
  --name "Forces of Darkness-featurette.mp4" ^
  --name "Gandalf the White-featurette.mp4" ^
  --name "Gollum's Song - Emiliana Torrini-other.mp4" ^
  --name "Inside Look - Extended Edition-behindthescenes.mp4" ^
  --name "On the Set - The Lord of the Rings The Two Towers-behindthescenes.mp4" ^
  --name "Preview of The Return of the King-behindthescenes.mp4" ^
  --name "Return to Middle-earth-behindthescenes.mp4" ^
  --name "The Battle of Helm's Deep-featurette.mp4" ^
  --name "The Long and Short of It-short.mp4" ^
  --name "The Making of The Long and Short of It-behindthescenes.mp4" ^
  --name "The Return of the King Video Game Trailer-trailer.mp4" ^
  --name "Theatrical Trailer 1-trailer.mp4" ^
  --name "Theatrical Trailer 2-trailer.mp4" ^
  --name "TV Spot-trailer.mp4"
if errorlevel 1 set "FAILED=1"

echo.
if "%FAILED%"=="1" (
  echo Some of it failed: see the messages above. Running this again picks up where it stopped.
  exit /b 1
)
echo All done. Now scan the Movies library in Roam so it picks up the new files.
endlocal
