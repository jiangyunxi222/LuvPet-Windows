#ifndef AppVersion
  #define AppVersion "1.0.1"
#endif
#ifndef InstallId
  #define InstallId "BandoriLovePet.Standalone"
#endif
#ifndef ShortcutName
  #define ShortcutName "LuvPet"
#endif

[Setup]
AppId={#InstallId}
AppName=LuvPet
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}
AppPublisher=LuvPet
DefaultDirName={localappdata}\Programs\BandoriLovePet
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
CloseApplicationsFilter=*.exe,*.dll
RestartApplications=no
SetupIconFile=panel\ControlPanel.ico
UninstallDisplayIcon={app}\BandoriLovePet.exe
UninstallDisplayName=LuvPet
OutputDir=dist
OutputBaseFilename=LuvPet-Setup
Compression=lzma2/fast
DiskSpanning=no
#ifdef CodeSigning
SignTool=LuvPet
SignedUninstaller=yes
#endif

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

[Files]
Source: "build\player\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
Type: files; Name: "{app}\resources\app\desktop\viewer-menu.html"
Type: files; Name: "{app}\resources\app\desktop\viewer-menu-preload.cjs"

[Icons]
Name: "{userprograms}\{#ShortcutName}"; Filename: "{app}\BandoriLovePet.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\{#ShortcutName}"; Filename: "{app}\BandoriLovePet.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\BandoriLovePet.exe"; Description: "{cm:LaunchProgram,LuvPet}"; Flags: nowait postinstall skipifsilent

[Code]
procedure RemovePreviousShortcut(const ShortcutPath: String);
var
  Shell, Shortcut: Variant;
begin
  if not FileExists(ShortcutPath) then
    Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Shortcut := Shell.CreateShortcut(ShortcutPath);
    if CompareText(Shortcut.TargetPath, ExpandConstant('{app}\BandoriLovePet.exe')) = 0 then
      DeleteFile(ShortcutPath);
  except
    Log('Could not inspect previous shortcut: ' + ShortcutPath);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RemovePreviousShortcut(ExpandConstant('{userprograms}\LovePet.lnk'));
    RemovePreviousShortcut(ExpandConstant('{userdesktop}\LovePet.lnk'));
  end;
end;
