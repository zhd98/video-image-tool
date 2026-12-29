[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Runtime.InteropServices;

public static class ModernFolderPicker {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(
        [In] string pszPath,
        [In] IntPtr pbc,
        [In] ref Guid riid,
        [Out, MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialogRCW {}

    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog {
        [PreserveSig] int Show([In] IntPtr parent);
        void SetFileTypes();
        void SetFileTypeIndex([In] uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise();
        void Unadvise();
        void SetOptions([In] uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItem psi);
        void SetFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItem psi);
        void GetFolder([MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);
        void GetCurrentSelection([MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);
        void SetFileName([In, MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([In, MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult([MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);
        void AddPlace();
        void SetDefaultExtension();
        void Close();
        void SetClientGuid();
        void ClearClientData();
        void SetFilter();
        void GetResults();
        void GetSelectedItems();
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        void BindToHandler();
        void GetParent();
        void GetDisplayName([In] uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes();
        void Compare();
    }

    public static string Pick(string title, string initialDir) {
        IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialogRCW();
        try {
            uint options;
            dialog.GetOptions(out options);
            // FOS_PICKFOLDERS (0x20) | FOS_FORCEFILESYSTEM (0x40) | FOS_PATHMUSTEXIST (0x800)
            dialog.SetOptions(options | 0x20 | 0x40 | 0x800);
            if (!string.IsNullOrEmpty(title)) {
                dialog.SetTitle(title);
            }
            if (!string.IsNullOrEmpty(initialDir)) {
                try {
                    Guid iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
                    IShellItem item;
                    SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref iid, out item);
                    dialog.SetFolder(item);
                    Marshal.ReleaseComObject(item);
                } catch {}
            }
            IntPtr hwnd = GetForegroundWindow();
            int hr = dialog.Show(hwnd);
            if (hr != 0) return "";
            IShellItem result;
            dialog.GetResult(out result);
            try {
                string path;
                // SIGDN_FILESYSPATH = 0x80058000
                result.GetDisplayName(0x80058000u, out path);
                return path ?? "";
            } finally {
                Marshal.ReleaseComObject(result);
            }
        } finally {
            Marshal.ReleaseComObject(dialog);
        }
    }
}
'@

Add-Type -TypeDefinition $code -Language CSharp
if ($env:FFW_COMPILE_ONLY -eq '1') {
    Write-Output 'COMPILE_OK'
    exit 0
}
$picked = [ModernFolderPicker]::Pick($env:FFW_PICK_TITLE, $env:FFW_PICK_INIT)
if ($picked) { Write-Output $picked }
