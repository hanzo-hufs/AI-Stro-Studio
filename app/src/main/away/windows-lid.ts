import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';

// LIDSWITCH 알림은 절전 정책과 별개다. 디스플레이 전원 신호는 덮개 이벤트로 쓰지 않는다.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms.dll -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public sealed class LidWatch : NativeWindow, IDisposable {
    private static readonly Guid LidGuid = new Guid("BA3E0F4D-B817-4094-A2D1-D56379E6A0F3");
    private IntPtr registration;

    [DllImport("powrprof.dll")]
    private static extern uint CallNtPowerInformation(int level, IntPtr input, uint inputSize, [Out] byte[] output, uint outputSize);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr RegisterPowerSettingNotification(IntPtr window, ref Guid setting, uint flags);
    [DllImport("user32.dll")]
    private static extern bool UnregisterPowerSettingNotification(IntPtr handle);

    public static void Listen() {
        // SYSTEM_POWER_CAPABILITIES의 세 번째 BOOLEAN이 LidPresent다. API에 버퍼의 크기도 알려준다.
        byte[] caps = new byte[256];
        if (CallNtPowerInformation(4, IntPtr.Zero, 0, caps, (uint)caps.Length) != 0)
            throw new InvalidOperationException("SystemPowerCapabilities");
        if (caps[2] == 0) { Console.WriteLine("NO_LID"); return; }
        using (var window = new LidWatch()) {
            window.CreateHandle(new CreateParams());
            Guid setting = LidGuid;
            window.registration = RegisterPowerSettingNotification(window.Handle, ref setting, 0);
            if (window.registration == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
            // 앱이 비정상 종료되어도 표준 입력 파이프가 닫히면 감시 프로세스를 끝낸다.
            var parent = new Thread(() => { Console.In.Read(); Environment.Exit(0); });
            parent.IsBackground = true;
            parent.Start();
            Console.WriteLine("READY");
            Application.Run();
        }
    }

    protected override void WndProc(ref Message message) {
        if (message.Msg == 0x0218 && message.WParam.ToInt64() == 0x8013 && message.LParam != IntPtr.Zero
            && (Guid)Marshal.PtrToStructure(message.LParam, typeof(Guid)) == LidGuid
            && Marshal.ReadInt32(message.LParam, 16) == 4) {
            int value = Marshal.ReadInt32(message.LParam, 20);
            if (value == 0 || value == 1) Console.WriteLine(value == 0 ? "LID 0" : "LID 1");
            message.Result = new IntPtr(1);
            return;
        }
        base.WndProc(ref message);
    }

    public void Dispose() {
        if (registration != IntPtr.Zero) UnregisterPowerSettingNotification(registration);
        if (Handle != IntPtr.Zero) DestroyHandle();
    }
}
'@
[LidWatch]::Listen()
`;

export function createWindowsLidMonitor(onError: (error: Error) => void) {
  const close = new Set<() => void>();
  const open = new Set<() => void>();
  let child: ChildProcess | undefined;
  let disabled = false;

  function start(): void {
    const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const processHandle = spawn(executable, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    child = processHandle;
    let previous: string | undefined;
    const timeout = setTimeout(() => fail('덮개 알림 등록 시간이 초과되었습니다.'), 15_000);
    timeout.unref();
    const lines = createInterface({ input: processHandle.stdout });

    function disable(): boolean {
      if (child !== processHandle) return false;
      disabled = true;
      child = undefined;
      clearTimeout(timeout);
      lines.close();
      processHandle.kill();
      return true;
    }

    function fail(message: string): void {
      if (disable()) onError(new Error(message));
    }

    lines.on('line', line => {
      if (child !== processHandle) return;
      if (line === 'READY') { clearTimeout(timeout); return; }
      // 데스크톱 PC에는 덮개가 없다. 오류가 아니므로 조용히 끈다.
      if (line === 'NO_LID') { disable(); return; }
      if ((line !== 'LID 0' && line !== 'LID 1') || line === previous) return;
      const listeners = line === 'LID 0' ? [...close] : previous === 'LID 0' ? [...open] : [];
      previous = line;
      for (const listener of listeners) {
        try { listener(); } catch (error) { onError(error instanceof Error ? error : new Error(String(error))); }
      }
    });
    processHandle.once('error', () => fail('덮개 알림 브리지를 시작하지 못했습니다.'));
    processHandle.once('close', code => {
      clearTimeout(timeout);
      fail(`덮개 알림 브리지가 종료되었습니다 (${code ?? 'signal'}).`);
    });
  }

  function subscribe(listeners: Set<() => void>, listener: () => void): () => void {
    listeners.add(listener);
    if (child === undefined && !disabled) start();
    return () => {
      listeners.delete(listener);
      if (close.size === 0 && open.size === 0) {
        const running = child;
        child = undefined;
        running?.kill();
      }
    };
  }
  return { onLidClose: (listener: () => void) => subscribe(close, listener), onLidOpen: (listener: () => void) => subscribe(open, listener) };
}
