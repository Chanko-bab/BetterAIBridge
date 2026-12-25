#define MyAppName "BetterAIBridge"
; 版本唯一来源是仓库根 VERSION，由 build-installer.ps1 用 /DMyAppVersion 传入。
; 这里不再写默认值，避免出现第二个版本号。
#ifndef MyAppVersion
  #pragma error "MyAppVersion 未定义：请用 packaging\build-installer.ps1 编译（版本取自 VERSION）"
#endif
#define MyAppExeName "BetterAIBridge.exe"
#define MyShortcutName "BetterAIBridge"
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
VersionInfoVersion={#MyAppVersion}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoDescription={#MyAppName} 安装程序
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
Name: "chs"; MessagesFile: "ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加快捷方式："

[Files]
Source: "..\bin\betteraibridge.exe"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\THIRD-PARTY-NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
Type: files; Name: "{autoprograms}\BetterAIBridge.lnk"
Type: files; Name: "{autodesktop}\BetterAIBridge.lnk"; Tasks: desktopicon

[Icons]
Name: "{autoprograms}\{#MyShortcutName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyShortcutName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "启动 {#MyAppName}"; Flags: nowait postinstall skipifsilent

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

function ShortcutConflictMessage: String;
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
      Result := '快捷方式冲突，安装已取消。' + #13#10 + #13#10 +
        '桌面上已经有一个「{#MyShortcutName}.lnk」，但它指向别处：' + #13#10 + #13#10 +
        Target + #13#10 + #13#10 +
        '它属于另一份 BetterAIBridge（旧的 0.6.x，或另一个安装目录）。' + #13#10 +
        '为了不覆盖旧版、也不并排放两套，安装程序不会继续。' + #13#10 + #13#10 +
        '请先重命名或删除那个快捷方式，再运行安装程序。';
      Exit;
    end;
  end;

  Desk := ExpandConstant('{userdesktop}\{#MyAppName}.lnk');
  if FileExists(Desk) then
  begin
    Target := ShortcutTarget(Desk);
    if LooksLikeOldInstall(Target) then
      Result := '发现旧版快捷方式，安装已取消。' + #13#10 + #13#10 +
        '桌面上还有一个旧版（Python 0.6.x）的入口：' + #13#10 + #13#10 +
        Target + #13#10 + #13#10 +
        '新版本会把快捷方式改名为「{#MyShortcutName}.lnk」，不会覆盖它。' + #13#10 +
        '两份程序并排放着容易点错，数据也可能装到两个地方。' + #13#10 + #13#10 +
        '请先重命名或删除那个旧快捷方式（旧程序本体可以留着），再运行安装程序。';
  end;
end;

function InitializeSetup: Boolean;
begin
  // 注意：{app} 在 InitializeSetup 里还没确定，任何要展开 {app} 的检查都必须
  // 放到 PrepareToInstall。这里只做与安装目录无关的 WebView2 检查。
  Result := True;
  if not WebView2Installed then
  begin
    if MsgBox('没有找到 Microsoft WebView2 运行时。' + #13#10 +
      'BetterAIBridge 需要它来显示窗口。' + #13#10 + #13#10 +
      '建议先安装 WebView2，再运行安装程序。仍要继续吗？',
      mbConfirmation, MB_YESNO) = IDNO then
      Result := False;
  end;
end;

// PrepareToInstall 在用户选定目录之后运行，此时 {app} 才可展开；
// 返回非空字符串会中止安装并把这段文字显示给用户。
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := ShortcutConflictMessage;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    if Pos('/suppressmsgboxes', Lowercase(GetCmdTail)) = 0 then
    begin
      if MsgBox('要一并删除所有智能体的数据吗？' + #13#10 + #13#10 +
        '位置：%LOCALAPPDATA%\BetterAIBridgeNext' + #13#10 +
        '选「否」会保留智能体、记忆与聊天记录，只卸载程序。',
        mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(ExpandConstant('{localappdata}\BetterAIBridgeNext'), True, True, True);
    end;
  end;
end;
