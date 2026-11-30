param([string]$Name)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Security.AccessControl;
using System.Security.Principal;
public static class OrdoControlPipe {
  public static void Run(string name) {
    bool announced = false;
    while (true) {
      var sid = WindowsIdentity.GetCurrent().User;
      var acl = new PipeSecurity();
      acl.SetAccessRuleProtection(true, false); acl.SetOwner(sid);
      acl.AddAccessRule(new PipeAccessRule(sid, PipeAccessRights.FullControl, AccessControlType.Allow));
      using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
        PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, acl)) {
        if (!announced) { Console.Out.WriteLine("__READY__"); Console.Out.Flush(); announced = true; }
        pipe.WaitForConnection();
        var reader = new StreamReader(pipe, new UTF8Encoding(false));
        var text = new StringBuilder();
        bool valid = false;
        try {
          while (text.Length <= 262144) {
            var buffer = new char[1];
            var read = reader.ReadAsync(buffer, 0, 1);
            if (!read.Wait(3000) || read.Result == 0) break;
            if (buffer[0] == '\n') { valid = true; break; }
            text.Append(buffer[0]);
          }
          if (!valid) continue;
          Console.Out.WriteLine(text.ToString()); Console.Out.Flush();
          var response = Console.In.ReadLine();
          if (response == null) return;
          if (response == "__CLOSE__") continue;
          var bytes = Encoding.UTF8.GetBytes(response + "\n");
          pipe.Write(bytes, 0, bytes.Length); pipe.Flush();
        } catch (IOException) { }
      }
    }
  }
}
'@
[OrdoControlPipe]::Run($Name)
