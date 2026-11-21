#define MyAppName "BetterAIBridge"
#ifndef MyAppVersion
#define MyAppVersion "0.7.0"
#endif
#define MyAppExeName "BetterAIBridge.exe"
#define MyShortcutName "BetterAIBridgeLauncher"
#define MyAppPublisher "Chanko"
#define MyAppURL "https://github.com/Chanko-bab/BetterAIBridge"

[Setup]
AppId={{C7C16573-ADD1-4516-8312-40D68B83E078}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\Programs\BetterAIBridge
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=BetterAIBridge-Setup-{#MyAppVersion}
SetupIconFile=..\build\windows\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
CloseApplicationsFilter={#MyAppExeName}
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "..\bin\betteraibridge.exe"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
Type: files; Name: "{autoprograms}\BetterAIBridge.lnk"
Type: files; Name: "{autodesktop}\BetterAIBridge.lnk"; Tasks: desktopicon

[Icons]
Name: "{autoprograms}\{#MyShortcutName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyShortcutName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch {#MyAppName}"; Flags: nowait postinstall skipifsilent

[Code]
function WebView2InDir(const Dir: String): Boolean;
var
  FindRec: TFindRec;
begin
  Result := False;
  if FindFirst(Dir + '\*', FindRec) then
  begin
    try
      repeat
        if (FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then
          if FileExists(Dir + '\' + FindRec.Name + '\msedgewebview2.exe') then
          begin
            Result := True;
            Exit;
          end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

function WebView2Installed: Boolean;
begin
  Result :=
    WebView2InDir(ExpandConstant('{commonpf32}\Microsoft\EdgeWebView\Application')) or
    WebView2InDir(ExpandConstant('{localappdata}\Microsoft\EdgeWebView\Application'));
end;

function ShortcutTarget(const LinkFile: String): String;
var
  Shell, Link: Variant;
begin
  Result := '';
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(LinkFile);
    Result := Link.TargetPath;
  except
    Result := '';
  end;
end;

function LooksLikeOldInstall(const Target: String): Boolean;
var
  Ext, Dir: String;
begin
  Result := False;
  if Target = '' then
    Exit;
  Ext := Lowercase(ExtractFileExt(Target));
  Dir := Lowercase(ExtractFileDir(Target));
  if (Ext = '.vbs') or
     (Pos('betteraibridge 0.6', Dir) > 0) or
     (Pos('betteraibridge 0.6', Lowercase(Target)) > 0) then
    Result := True;
end;

function LauncherConflictMessage: String;
var
  AppExe, Desk, Target: String;
begin
  Result := '';
  AppExe := ExpandConstant('{app}\{#MyAppExeName}');

  Desk := ExpandConstant('{userdesktop}\{#MyShortcutName}.lnk');
  if FileExists(Desk) then
  begin
    Target := ShortcutTarget(Desk);
    if (Target <> '') and (CompareText(Target, AppExe) <> 0) then
    begin
      Result := 'The desktop shortcut "{#MyShortcutName}.lnk" already exists,' + #13#10 +
        'and it points somewhere else:' + #13#10 + #13#10 + Target + #13#10 + #13#10;
      Exit;
    end;
  end;

  Desk := ExpandConstant('{userdesktop}\{#MyAppName}.lnk');
  if FileExists(Desk) then
  begin
    Target := ShortcutTarget(Desk);
    if LooksLikeOldInstall(Target) then
      Result := 'An old BetterAIBridge 0.6.x launcher is still on the desktop:' + #13#10 + #13#10 +
        Target + #13#10 + #13#10;
  end;
end;

function InitializeSetup: Boolean;
var
  Conflict: String;
begin
  Conflict := LauncherConflictMessage;
  if Conflict <> '' then
  begin
    MsgBox(Conflict +
      'That launcher belongs to a different copy (the old 0.6.x install, or another folder).' + #13#10 +
      'Setup will not overwrite it and will not install a second copy side by side.' + #13#10 + #13#10 +
      'Remove or rename the old shortcut, then run Setup again.',
      mbCriticalError, MB_OK);
    Result := False;
    Exit;
  end;

  Result := True;
  if not WebView2Installed then
  begin
    if MsgBox('Microsoft WebView2 Runtime was not found.' + #13#10 +
      'BetterAIBridge needs it to display its windows.' + #13#10 + #13#10 +
      'Install WebView2 first, then run Setup again. Continue anyway?',
      mbConfirmation, MB_YESNO) = IDNO then
      Result := False;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    if Pos('/suppressmsgboxes', Lowercase(GetCmdTail)) = 0 then
    begin
      if MsgBox('Delete all agent data in %LOCALAPPDATA%\BetterAIBridgeNext?' + #13#10 +
        'Choose No to keep your agents and chat history.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(ExpandConstant('{localappdata}\BetterAIBridgeNext'), True, True, True);
    end;
  end;
end;
