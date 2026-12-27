; Inno Setup script. Build with:
;   ISCC /DVersion=0.1.0 /DPayload=C:\path\to\payload /DOutput=C:\path\to\folder installer.iss
[Setup]
AppId={{6E0B2B0C-5B0F-4C38-9C5F-7D0E2A3A7F41}
AppName=LatexEditor
AppVersion={#Version}
AppVerName=LatexEditor {#Version}
AppPublisher=Mohamed Haytam Soukrati
AppPublisherURL=https://github.com/codinghaytam/Latex-editor
DefaultDirName={localappdata}\Programs\LatexEditor
DisableProgramGroupPage=yes
; Installs for the current user only, so no administrator password is needed.
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
LicenseFile={#Payload}\LICENSE
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\LatexEditor.exe
UninstallDisplayName=LatexEditor
WizardStyle=modern
Compression=lzma2/normal
SolidCompression=yes
LZMANumBlockThreads=4
OutputDir={#Output}
OutputBaseFilename=LatexEditor-{#Version}-windows-x86_64-setup

[Tasks]
Name: desktopicon; Description: "Create a desktop icon"

[InstallDelete]
; Leftovers from an older version could be loaded by mistake.
Type: filesandordirs; Name: "{app}\backend"
Type: filesandordirs; Name: "{app}\frontend"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\tex"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\LatexEditor"; Filename: "{app}\LatexEditor.exe"; AppUserModelID: "LatexEditor"
Name: "{autodesktop}\LatexEditor"; Filename: "{app}\LatexEditor.exe"; AppUserModelID: "LatexEditor"; Tasks: desktopicon

[Run]
Filename: "{app}\LatexEditor.exe"; Description: "Start LatexEditor"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Projects and settings are elsewhere and are kept.
Type: filesandordirs; Name: "{app}\backend"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\tex"
Type: filesandordirs; Name: "{localappdata}\LatexEditor\cache"
