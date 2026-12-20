import { execFile } from 'node:child_process';
import path from 'node:path';
import { isComputerUseEstopActive } from './config';
import { DesktopPolicyError, type WindowRecord } from './allowed-window';
import type { DesktopInspectHost, DesktopInspectResult } from './guard';
import { cleanWindows, DesktopBackendError, MAX_PNG_BYTES, isRecord, type DesktopBackend } from './types';

// 스크립트는 고정 문자열이다. 요청 인자와 경로는 별도 환경변수에서만 읽는다.
const BRIDGE = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Assert-Running {
  $marker = $env:AISTRO_CUA_ESTOP
  if ([string]::IsNullOrWhiteSpace($marker)) { throw 'E-STOP' }
  try { [void][IO.File]::GetAttributes($marker) }
  catch [IO.FileNotFoundException] {
    if ([IO.Directory]::Exists([IO.Path]::GetDirectoryName($marker))) { return }
    throw
  }
  throw 'E-STOP'
}
Assert-Running
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class AiStroDesktop {
  [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct Mouse {
    public int X, Y;
    public uint Data, Flags, Time;
    public UIntPtr Extra;
  }
  [StructLayout(LayoutKind.Sequential)] struct Keyboard {
    public ushort Key, Scan;
    public uint Flags, Time;
    public UIntPtr Extra;
  }
  [StructLayout(LayoutKind.Explicit)] struct EventData {
    [FieldOffset(0)] public Mouse Mouse;
    [FieldOffset(0)] public Keyboard Keyboard;
  }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public EventData Data; }
  public class Window {
    public string title { get; set; }
    public int x { get; set; }
    public int y { get; set; }
    public int width { get; set; }
    public int height { get; set; }
    public string hwnd { get; set; }
    public int pid { get; set; }
    public string exePath { get; set; }
    public int parentPid { get; set; }
    public int zOrder { get; set; }
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessBasicInformation {
    public IntPtr Reserved1, PebBaseAddress, Reserved2a, Reserved2b, UniqueProcessId, InheritedFromUniqueProcessId;
  }
  delegate bool EnumProc(IntPtr handle, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr handle, out Rect rect);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
  [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr hdc, int index);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int info, ref ProcessBasicInformation pbi, int size, out int ret);

  static string ExePath(int pid) {
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return "";
    try {
      var text = new StringBuilder(32768);
      int size = text.Capacity;
      return QueryFullProcessImageName(handle, 0, text, ref size) ? text.ToString() : "";
    } finally { CloseHandle(handle); }
  }
  static int ParentPid(int pid) {
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return 0;
    try {
      var info = new ProcessBasicInformation();
      int ret;
      if (NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf(info), out ret) != 0) return 0;
      return info.InheritedFromUniqueProcessId.ToInt32();
    } finally { CloseHandle(handle); }
  }
  public static string ForegroundHwnd() {
    IntPtr hwnd = GetForegroundWindow();
    return hwnd == IntPtr.Zero ? "" : hwnd.ToInt64().ToString();
  }
  public static int Dpi() {
    IntPtr dc = GetDC(IntPtr.Zero);
    int dpi = GetDeviceCaps(dc, 88);
    ReleaseDC(IntPtr.Zero, dc);
    return dpi > 0 ? dpi : 96;
  }
  public static int[] Bounds(IntPtr hwnd) {
    Rect r;
    if (!GetWindowRect(hwnd, out r) || r.Right <= r.Left || r.Bottom <= r.Top) return null;
    return new[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }
  public static bool PrintTo(IntPtr hwnd, IntPtr hdc) {
    return PrintWindow(hwnd, hdc, 2);
  }

  public static List<Window> Windows() {
    var result = new List<Window>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      Rect r;
      var title = new StringBuilder(301);
      if (!GetWindowRect(hwnd, out r) || r.Right <= r.Left || r.Bottom <= r.Top
          || GetWindowText(hwnd, title, title.Capacity) <= 0) return true;
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      int processId = unchecked((int)pid);
      result.Add(new Window {
        title = title.ToString(), x = r.Left, y = r.Top,
        width = r.Right - r.Left, height = r.Bottom - r.Top,
        hwnd = hwnd.ToInt64().ToString(), pid = processId,
        exePath = ExePath(processId), parentPid = ParentPid(processId),
        zOrder = result.Count
      });
      return result.Count < 40;
    }, IntPtr.Zero);
    return result;
  }

  static void CheckModifiers() {
    foreach (int key in new [] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) {
      if ((GetAsyncKeyState(key) & 0x8000) != 0) throw new InvalidOperationException();
    }
  }
  static void Send(Input[] inputs, Input[] release) {
    int size = Marshal.SizeOf(typeof(Input));
    uint sent = SendInput((uint) inputs.Length, inputs, size);
    if (sent == inputs.Length) return;
    if (sent > 0 && release.Length > 0) SendInput((uint) release.Length, release, size);
    throw new InvalidOperationException();
  }
  static Input MouseEvent(uint flags, int data) {
    return new Input { Type = 0, Data = new EventData { Mouse = new Mouse { Flags = flags, Data = unchecked((uint) data) } } };
  }
  static Input KeyEvent(ushort key, ushort scan, uint flags) {
    return new Input { Type = 1, Data = new EventData { Keyboard = new Keyboard { Key = key, Scan = scan, Flags = flags } } };
  }
  static void Position(int x, int y) {
    Point actual;
    if (!SetCursorPos(x, y) || !GetCursorPos(out actual) || x != actual.X || y != actual.Y) throw new InvalidOperationException();
  }
  public static void Click(int x, int y, string button) {
    uint down, up;
    switch (button) {
      case "left": down = 2; up = 4; break;
      case "right": down = 8; up = 16; break;
      case "middle": down = 32; up = 64; break;
      default: throw new ArgumentException();
    }
    CheckModifiers();
    Position(x, y);
    var release = MouseEvent(up, 0);
    Send(new [] { MouseEvent(down, 0), release }, new [] { release });
  }
  public static void Scroll(int x, int y, int deltaY) {
    CheckModifiers();
    Position(x, y);
    Send(new [] { MouseEvent(0x0800, -deltaY) }, new Input[0]);
  }
  public static void TypeText(string value) {
    if (value == null || value.Length < 1 || value.Length > 500) throw new ArgumentException();
    CheckModifiers();
    var keys = new List<Input>();
    var releases = new List<Input>();
    foreach (char c in value) {
      if (c < 0x20 || c == 0x7f) throw new ArgumentException();
      keys.Add(KeyEvent(0, c, 4));
      var release = KeyEvent(0, c, 6);
      keys.Add(release);
      releases.Add(release);
    }
    Send(keys.ToArray(), releases.ToArray());
  }
  public static void Key(ushort key, ushort modifier, bool extended) {
    CheckModifiers();
    uint flags = extended ? 1u : 0u;
    var down = KeyEvent(key, 0, flags);
    var up = KeyEvent(key, 0, flags | 2u);
    if (modifier == 0) Send(new [] { down, up }, new [] { up });
    else {
      var release = KeyEvent(modifier, 0, 2);
      Send(new [] { KeyEvent(modifier, 0, 0), down, up, release }, new [] { up, release });
    }
  }
}
'@
[void][AiStroDesktop]::SetProcessDPIAware()
$x = [int]$env:AISTRO_CUA_X
$y = [int]$env:AISTRO_CUA_Y
switch -CaseSensitive ($env:AISTRO_CUA_ACTION) {
  'screenshot' {
    Add-Type -AssemblyName System.Drawing
    $hwndVal = [int64]0
    if (-not [int64]::TryParse($env:AISTRO_CUA_HWND, [ref]$hwndVal) -or $hwndVal -eq 0) { throw 'Capture' }
    $hwnd = [IntPtr]$hwndVal
    $box = [AiStroDesktop]::Bounds($hwnd)
    if ($null -eq $box -or $box[2] -le 0 -or $box[3] -le 0 -or ([long]$box[2] * $box[3]) -gt 40000000) { throw 'Capture' }
    Assert-Running
    $bitmap = New-Object System.Drawing.Bitmap($box[2], $box[3])
    try {
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $hdc = $graphics.GetHdc()
        try {
          if (-not [AiStroDesktop]::PrintTo($hwnd, $hdc)) { throw 'Capture' }
        } finally { $graphics.ReleaseHdc($hdc) }
      } finally { $graphics.Dispose() }
      $width = [Math]::Min([int]$env:AISTRO_CUA_WIDTH, $bitmap.Width)
      $height = [Math]::Max(1, [int][Math]::Round($bitmap.Height * $width / [double]$bitmap.Width))
      $scaled = New-Object System.Drawing.Bitmap($bitmap, $width, $height)
      try {
        $memory = New-Object IO.MemoryStream
        try {
          $scaled.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
          Assert-Running
          [Console]::Write([Convert]::ToBase64String($memory.ToArray()))
        } finally { $memory.Dispose() }
      } finally { $scaled.Dispose() }
    } finally { $bitmap.Dispose() }
  }
  'windows' {
    Assert-Running
    $items = [AiStroDesktop]::Windows().ToArray()
    $payload = @{
      windows = $items
      foregroundHwnd = [AiStroDesktop]::ForegroundHwnd()
      dpi = [AiStroDesktop]::Dpi()
    }
    Assert-Running
    [Console]::Write((ConvertTo-Json -InputObject $payload -Depth 4 -Compress))
  }
  'click' {
    Assert-Running
    [AiStroDesktop]::Click($x, $y, $env:AISTRO_CUA_BUTTON)
    if ($env:AISTRO_CUA_DOUBLE -eq '1') {
      Start-Sleep -Milliseconds 50
      Assert-Running
      [AiStroDesktop]::Click($x, $y, $env:AISTRO_CUA_BUTTON)
    }
  }
  'type' {
    Assert-Running
    [AiStroDesktop]::TypeText($env:AISTRO_CUA_TEXT)
  }
  'key' {
    $keys = @{
      'Enter'=13; 'Tab'=9; 'Escape'=27; 'Backspace'=8; 'Delete'=46; 'Up'=38; 'Down'=40
      'Left'=37; 'Right'=39; 'Home'=36; 'End'=35; 'PageUp'=33; 'PageDown'=34
      'Ctrl+C'=67; 'Ctrl+V'=86; 'Ctrl+A'=65; 'Ctrl+Z'=90; 'Alt+Tab'=9
    }
    $name = $env:AISTRO_CUA_KEY
    if (-not $keys.ContainsKey($name)) { throw 'Invalid key' }
    $modifier = if ($name.StartsWith('Ctrl+')) { 17 } elseif ($name -eq 'Alt+Tab') { 18 } else { 0 }
    $vk = $keys[$name]
    Assert-Running
    [AiStroDesktop]::Key($vk, $modifier, ($vk -in 33,34,35,36,37,38,39,40,46))
  }
  'scroll' {
    Assert-Running
    [AiStroDesktop]::Scroll($x, $y, [int]$env:AISTRO_CUA_DELTA)
  }
  default { throw 'Invalid desktop action' }
}
`;

interface LaunchOptions {
  readonly shell: false;
  readonly windowsHide: true;
  readonly timeout: number;
  readonly maxBuffer: number;
  readonly encoding: 'utf8';
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}

type DesktopExec = (file: string, args: string[], options: LaunchOptions) => Promise<string>;
const execute: DesktopExec = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, options, (failure, stdout) => {
    if (failure) reject(new Error('Windows desktop operation failed'));
    else resolve(stdout);
  });
});

function integerField(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function parseWindowRecord(item: unknown, index: number): WindowRecord | null {
  if (!isRecord(item)) return null;
  const cleaned = cleanWindows([item])[0];
  if (cleaned === undefined) return null;
  const hwnd = typeof item.hwnd === 'string' && /^[0-9]+$/.test(item.hwnd) ? item.hwnd : null;
  const pid = integerField(item.pid);
  const parentPid = integerField(item.parentPid) ?? 0;
  const zOrder = integerField(item.zOrder) ?? index;
  const exePath = typeof item.exePath === 'string' ? item.exePath.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512) : '';
  if (hwnd === null || pid === null) return null;
  return { ...cleaned, hwnd, pid, exePath, parentPid, zOrder };
}

export function parseInspectPayload(raw: string): DesktopInspectResult {
  const value = JSON.parse(raw) as unknown;
  if (!isRecord(value) || !Array.isArray(value.windows)) throw new Error('Invalid window list');
  const windows = value.windows.map(parseWindowRecord).filter((item): item is WindowRecord => item !== null);
  const foregroundHwnd = typeof value.foregroundHwnd === 'string' && /^[0-9]*$/.test(value.foregroundHwnd) ? value.foregroundHwnd : '';
  const dpi = integerField(value.dpi) ?? 96;
  return { windows, foregroundHwnd, dpi: dpi > 0 ? dpi : 96 };
}

export function createWinDesktopBackend(options: {
  readonly estopFilePath: string | undefined;
  readonly platform?: NodeJS.Platform;
  readonly exec?: DesktopExec;
}): DesktopBackend & DesktopInspectHost {
  const exec = options.exec ?? execute;
  async function run(action: string, params: Record<string, string> = {}): Promise<string> {
    if ((options.platform ?? process.platform) !== 'win32') throw new DesktopBackendError('unsupported-platform');
    if (await isComputerUseEstopActive(options.estopFilePath)) throw new DesktopBackendError('estop');
    const root = process.env.SystemRoot;
    if (!root || !/^[a-z]:[\\/]/i.test(root)) throw new Error('Windows system directory unavailable');
    const system32 = path.win32.join(root, 'System32');
    const powershell = path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return exec(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', BRIDGE], {
      shell: false, windowsHide: true, timeout: 10_000, encoding: 'utf8', cwd: system32,
      maxBuffer: Math.ceil(MAX_PNG_BYTES / 3) * 4,
      env: {
        SystemRoot: root, WINDIR: root, TEMP: process.env.TEMP, TMP: process.env.TMP,
        AISTRO_CUA_ACTION: action, AISTRO_CUA_ESTOP: options.estopFilePath, ...params,
      },
    });
  }
  async function inspect(): Promise<DesktopInspectResult> {
    return parseInspectPayload(await run('windows'));
  }
  return {
    inspect,
    captureWindow: async (hwnd, maxWidth) => {
      if (!/^[1-9][0-9]*$/.test(hwnd)) throw new DesktopPolicyError('capture-failed');
      const data = (await run('screenshot', { AISTRO_CUA_HWND: hwnd, AISTRO_CUA_WIDTH: String(maxWidth) })).trim();
      if (data.length === 0) throw new DesktopPolicyError('capture-failed');
      return data;
    },
    screenshot: async () => {
      if ((options.platform ?? process.platform) !== 'win32') throw new DesktopBackendError('unsupported-platform');
      if (await isComputerUseEstopActive(options.estopFilePath)) throw new DesktopBackendError('estop');
      throw new DesktopPolicyError('capture-failed');
    },
    listWindows: async () => cleanWindows((await inspect()).windows),
    async click({ x, y, button, doubleClick }) {
      await run('click', { AISTRO_CUA_X: String(x), AISTRO_CUA_Y: String(y), AISTRO_CUA_BUTTON: button, AISTRO_CUA_DOUBLE: doubleClick ? '1' : '0' });
    },
    async type(text) { await run('type', { AISTRO_CUA_TEXT: text }); },
    async key(key) { await run('key', { AISTRO_CUA_KEY: key }); },
    async scroll({ x, y, deltaY }) {
      await run('scroll', { AISTRO_CUA_X: String(x), AISTRO_CUA_Y: String(y), AISTRO_CUA_DELTA: String(deltaY) });
    },
  };
}
