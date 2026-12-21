using System.Runtime.InteropServices;
using System.Text;
using System.Runtime.Versioning;

// Use the Windows Japanese dictionary offline; never send speech text to a service.
[SupportedOSPlatform("windows")]
internal static class JapaneseReading
{
    private static readonly SemaphoreSlim gate = new(1, 1);
    public static string[] Read(string[] texts)
    {
        if (texts.Length is < 1 or > 4 || texts.Any(t => t == null || t.Length > 4096))
            throw new ArgumentException("Invalid Japanese reading request");
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (!gate.Wait(0)) throw new InvalidOperationException("Japanese reading is busy");
        string[]? result = null;
        Exception? error = null;
        var thread = new Thread(() =>
        {
            IFELanguage? language = null;
            try
            {
                var type = Type.GetTypeFromProgID("MSIME.Japan")
                    ?? throw new InvalidOperationException("Japanese IME is unavailable");
                language = (IFELanguage)Activator.CreateInstance(type)!;
                Marshal.ThrowExceptionForHR(language.Open());
                result = texts.Select(text =>
                {
                    if (text.Length == 0) return "";
                    Marshal.ThrowExceptionForHR(language.GetPhonetic(text.Normalize(NormalizationForm.FormKC), 1, -1, out string reading));
                    return new string(reading.Select(c => c is >= 'ァ' and <= 'ヶ' ? (char)(c - 0x60) : c).ToArray());
                }).ToArray();
            }
            catch (Exception ex) { error = ex; }
            finally
            {
                if (language != null)
                {
                    language.Close();
                    Marshal.FinalReleaseComObject(language);
                }
                gate.Release();
            }
        }) { IsBackground = true, Name = "Japanese reading" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        if (!thread.Join(2000)) throw new TimeoutException("Japanese reading timed out");
        if (error != null) throw new InvalidOperationException("Japanese reading unavailable", error);
        return result!;
    }

    [ComImport, Guid("019F7152-E6DB-11D0-83C3-00C04FDDB82E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFELanguage
    {
        [PreserveSig] int Open();
        [PreserveSig] int Close();
        [PreserveSig] int GetJMorphResult(uint request, uint mode, int length, IntPtr input, IntPtr info, out IntPtr result);
        [PreserveSig] int GetConversionModeCaps(out uint caps);
        [PreserveSig] int GetPhonetic([MarshalAs(UnmanagedType.BStr)] string text, int start, int length,
            [MarshalAs(UnmanagedType.BStr)] out string reading);
        [PreserveSig] int GetConversion([MarshalAs(UnmanagedType.BStr)] string text, int start, int length,
            [MarshalAs(UnmanagedType.BStr)] out string conversion);
    }
}
