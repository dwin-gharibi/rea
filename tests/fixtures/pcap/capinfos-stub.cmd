@echo off

if "%~1"=="--version" (
    echo Capinfos ^(Wireshark^) 4.6.6-windows-stub
    exit /b 0
)

if not "%~1"=="-M" exit /b 2
if not "%~2"=="-S" exit /b 2
if not "%~3"=="-t" exit /b 2
if not "%~4"=="-E" exit /b 2
if not "%~5"=="-l" exit /b 2
if not "%~6"=="-c" exit /b 2
if not "%~7"=="-u" exit /b 2
if not "%~8"=="-a" exit /b 2
if not "%~9"=="-e" exit /b 2
shift
shift
shift
shift
if not "%~6"=="-H" exit /b 2
if not "%~7"=="--" exit /b 2
if "%~8"=="" exit /b 2

echo File name:           capture.pcap
echo File type:           Wireshark/tcpdump/... - pcap
echo File encapsulation:  Ethernet
echo Packet size limit:   file hdr: 262144 bytes
echo Number of packets:   3
echo Capture duration:    0.123 seconds
echo Earliest packet time: 1791728020.608505
echo Latest packet time:   1791728020.981978
exit /b 0
