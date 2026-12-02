using System.Net.Http.Headers;
using System.Text.Json;
using AgroPackUrlManager.Data;
using Microsoft.AspNetCore.Http.Features;

var builder = WebApplication.CreateBuilder(args);

const long MaxRequestBytes = 60L * 1024 * 1024; // hard ceiling; the real per-file limit is Upload:MaxFileSizeMB
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = MaxRequestBytes);
builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = MaxRequestBytes);

builder.Services.AddRazorPages();
builder.Services.AddSingleton<ProductRepository>();

var app = builder.Build();

app.UseStaticFiles();
app.UseRouting();
app.MapRazorPages();

var api = app.MapGroup("/api");

// Grid data: one page of products (with their URL) plus the counts used by the filter buttons.
api.MapGet("/list", (string table, string q, string status, int? page, int? size, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        var r = await repo.ListAsync(table, q, status, page ?? 1, size ?? 10);
        return new
        {
            ok = true,
            total = r.Total,
            withPdf = r.WithUrl,
            filtered = r.Filtered,
            page = r.Page,
            pages = r.Pages,
            size = r.PageSize,
            items = r.Items
        };
    }));

api.MapGet("/search", (string table, string q, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () => new { ok = true, items = await repo.SearchAsync(table, q) }));

api.MapGet("/product", (string table, string pk, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        var p = await repo.GetByPkAsync(table, pk);
        return p == null
            ? (object)new { ok = false, message = "Product not found." }
            : new { ok = true, item = p };
    }));

api.MapPost("/saveurl", (SaveUrlRequest req, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        bool updated = await repo.UpdateUrlAsync(req.Table, req.Pk, req.Url);
        return updated
            ? (object)new { ok = true }
            : new { ok = false, message = "Not updated: product not found or it already has a URL." };
    }));

// Add a new product (form fields + an optional PDF). Only the product name and the product code are required.
// If a PDF is sent it is uploaded first; if saving the product then fails, the uploaded file is removed again.
api.MapPost("/addproduct", (HttpRequest request, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        if (!request.HasFormContentType)
            throw new ArgumentException("Invalid request.");

        var form = await request.ReadFormAsync();
        string table = form["table"].ToString();
        ProductRepository.ResolveTable(table); // validates against the whitelist

        var values = new Dictionary<string, string>();
        foreach (var c in ProductRepository.AddColumns)
            values[c.Name] = form[c.Name].ToString();

        ProductRepository.Prepare(values); // checks every field before anything is uploaded

        string code = values["SKU_code"].Trim();
        if (await repo.CodeExistsAsync(table, code))
            throw new ArgumentException("A product with the code \"" + code + "\" already exists.");

        var file = form.Files.GetFile("file");
        SavedPdf saved = null;
        if (file != null && file.Length > 0)
        {
            saved = await PdfStorage.SaveAsync(file, cfg);
            values["URL"] = saved.Url; // an uploaded PDF wins over a pasted link
        }

        try
        {
            var p = await repo.AddProductAsync(table, values);
            return new { ok = true, item = p, url = p.Url, fileName = saved?.FileName };
        }
        catch
        {
            if (saved != null) await saved.Rollback();
            throw;
        }
    }));

// Diagnostic: open /api/uploadtest in the browser to check the receiver, the key and the public URL.
api.MapGet("/uploadtest", (IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        string receiver = cfg["Upload:ReceiverUrl"];
        string key = cfg["Upload:ReceiverKey"];
        string baseUrl = cfg["Upload:PublicBaseUrl"];
        if (string.IsNullOrWhiteSpace(receiver))
            return new { ok = false, message = "Upload:ReceiverUrl is empty (local folder mode). Nothing to test." };

        JsonElement r;
        try
        {
            using var mc = new MultipartFormDataContent();
            mc.Add(new StringContent("ping"), "action");
            r = await Remote.Post(receiver, key, mc);
        }
        catch (Exception ex)
        {
            return new { ok = false, message = "Cannot reach the receiver: " + ex.Message };
        }

        if (!r.GetProperty("ok").GetBoolean())
            return new { ok = false, message = "Receiver says: " + r.GetProperty("message").GetString() };

        string sample = r.GetProperty("sample").GetString();
        int count = r.GetProperty("count").GetInt32();
        if (string.IsNullOrEmpty(sample))
            return new { ok = true, message = "Receiver and key are OK, but the PDF folder has no PDFs to test the public URL." };

        string testUrl = baseUrl.TrimEnd('/') + "/" + Uri.EscapeDataString(sample);
        bool reachable = await Remote.UrlReachable(testUrl);
        return new
        {
            ok = reachable,
            message = reachable
                ? "Receiver, key and public URL all work (" + count + " PDFs in folder). Example: " + testUrl
                : "Receiver works, but " + testUrl + " does not open. The receiver's PdfVirtualFolder is not the folder served as " + baseUrl
        };
    }));

// Upload a PDF for an existing product: save it, build the link from the file name, verify it opens, save it as the product URL.
api.MapPost("/uploadpdf", (HttpRequest request, ProductRepository repo, IConfiguration cfg) =>
    Run(cfg, async () =>
    {
        if (!request.HasFormContentType)
            throw new ArgumentException("Invalid upload request.");

        var form = await request.ReadFormAsync();
        string table = form["table"].ToString();
        string pk = form["pk"].ToString();
        var file = form.Files.GetFile("file");

        ProductRepository.ResolveTable(table); // validates against the whitelist
        if (file == null || file.Length == 0)
            throw new ArgumentException("Please choose a PDF file.");

        // Product must exist and must not already have a URL.
        var product = await repo.GetByPkAsync(table, pk);
        if (product == null)
            throw new ArgumentException("Product not found.");
        if (!string.IsNullOrWhiteSpace(product.Url))
            throw new ArgumentException("This product already has a URL.");

        var saved = await PdfStorage.SaveAsync(file, cfg);

        bool updated;
        try
        {
            updated = await repo.UpdateUrlAsync(table, pk, saved.Url);
        }
        catch
        {
            await saved.Rollback();
            throw;
        }

        if (!updated)
        {
            await saved.Rollback();
            return (object)new { ok = false, message = "Not updated: product not found or it already has a URL." };
        }

        return new { ok = true, url = saved.Url, fileName = saved.FileName };
    }));

app.Run();

static async Task<IResult> Run(IConfiguration cfg, Func<Task<object>> action)
{
    try
    {
        return Results.Json(await action());
    }
    catch (ArgumentException ex)
    {
        return Results.Json(new { ok = false, message = ex.Message });
    }
    catch (Exception ex)
    {
        bool details = cfg.GetValue<bool>("ShowErrorDetails");
        return Results.Json(new
        {
            ok = false,
            message = details ? ex.Message : "Server error. Please check the configuration."
        });
    }
}

public record SaveUrlRequest(string Table, string Pk, string Url);

// A PDF that has been saved on the website. Rollback() removes it again.
public record SavedPdf(string Url, string FileName, Func<Task> Rollback);

public static class PdfStorage
{
    // Checks the file, saves it (via the website receiver or a local folder), builds the link from the
    // file name and makes sure the link really opens. Throws ArgumentException with a clear message otherwise.
    public static async Task<SavedPdf> SaveAsync(IFormFile file, IConfiguration cfg)
    {
        if (file == null || file.Length == 0)
            throw new ArgumentException("Please choose a PDF file.");

        string baseUrl = cfg["Upload:PublicBaseUrl"];
        if (string.IsNullOrWhiteSpace(baseUrl))
            throw new ArgumentException("Upload:PublicBaseUrl is missing in appsettings.json.");

        string receiver = cfg["Upload:ReceiverUrl"];
        string key = cfg["Upload:ReceiverKey"];
        string localFolder = cfg["Upload:PhysicalPath"];
        bool useReceiver = !string.IsNullOrWhiteSpace(receiver);

        if (!useReceiver)
        {
            if (string.IsNullOrWhiteSpace(localFolder))
                throw new ArgumentException("Set Upload:ReceiverUrl (website upload) or Upload:PhysicalPath (folder) in appsettings.json.");
            if (localFolder.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Upload:PhysicalPath must be a folder path like D:\\Websites\\PDF, not a web address. To upload to the website use Upload:ReceiverUrl.");
        }
        else if (string.IsNullOrWhiteSpace(key))
        {
            throw new ArgumentException("Upload:ReceiverKey is missing in appsettings.json.");
        }

        int maxMb = cfg.GetValue<int?>("Upload:MaxFileSizeMB") ?? 25;
        if (file.Length > maxMb * 1024L * 1024L)
            throw new ArgumentException("File is too large. Maximum allowed size is " + maxMb + " MB.");

        // Clean the file name (no paths, no illegal characters, must be .pdf).
        string name = Path.GetFileName(file.FileName ?? "");
        foreach (char c in Path.GetInvalidFileNameChars())
            name = name.Replace(c, '_');
        name = name.Trim();
        if (!name.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Only .pdf files are allowed.");
        if (name.Length > 150)
            name = name.Substring(0, 146) + ".pdf";

        // Real PDF check: file must start with %PDF-
        var head = new byte[5];
        using (var probe = file.OpenReadStream())
        {
            int read = await probe.ReadAsync(head, 0, 5);
            if (read < 5 || head[0] != 0x25 || head[1] != 0x50 || head[2] != 0x44 || head[3] != 0x46 || head[4] != 0x2D)
                throw new ArgumentException("This file is not a valid PDF.");
        }

        string finalName = name;
        Func<Task> rollback;

        if (useReceiver)
        {
            // Send the file to the website; it saves it in the PDF folder and tells us the final name.
            using (var mc = new MultipartFormDataContent())
            using (var src = file.OpenReadStream())
            {
                mc.Add(new StringContent("save"), "action");
                var sc = new StreamContent(src);
                sc.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
                mc.Add(sc, "file", name);

                var r = await Remote.Post(receiver, key, mc);
                if (!r.GetProperty("ok").GetBoolean())
                    throw new ArgumentException(r.GetProperty("message").GetString());
                finalName = r.GetProperty("fileName").GetString();
            }

            string savedName = finalName;
            rollback = async () =>
            {
                try
                {
                    using var del = new MultipartFormDataContent();
                    del.Add(new StringContent("delete"), "action");
                    del.Add(new StringContent(savedName), "name");
                    await Remote.Post(receiver, key, del);
                }
                catch { }
            };
        }
        else
        {
            Directory.CreateDirectory(localFolder);

            string stem = Path.GetFileNameWithoutExtension(name);
            string fullPath = Path.Combine(localFolder, finalName);
            int n = 1;
            while (File.Exists(fullPath))
            {
                finalName = stem + "_" + n + ".pdf";
                fullPath = Path.Combine(localFolder, finalName);
                n++;
            }

            using (var fs = new FileStream(fullPath, FileMode.CreateNew, FileAccess.Write))
            using (var src = file.OpenReadStream())
            {
                await src.CopyToAsync(fs);
            }

            string pathToDelete = fullPath;
            rollback = () => { try { File.Delete(pathToDelete); } catch { } return Task.CompletedTask; };
        }

        // Link is generated from the saved file name.
        string url = baseUrl.TrimEnd('/') + "/" + Uri.EscapeDataString(finalName);

        // Make sure the link really opens before it is saved in the database.
        if (!await Remote.UrlReachable(url))
        {
            await rollback();
            throw new ArgumentException("The file was uploaded but it does not open at " + url +
                ". The upload folder is not the folder served as " + baseUrl +
                ". The uploaded file was removed and nothing was saved. Open /api/uploadtest to diagnose.");
        }

        return new SavedPdf(url, finalName, rollback);
    }
}

public static class Remote
{
    private static readonly HttpClient UploadHttp = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
    private static readonly HttpClient CheckHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };

    // Calls UploadReceiver.ashx and returns its JSON answer.
    public static async Task<JsonElement> Post(string receiverUrl, string key, MultipartFormDataContent content)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, receiverUrl) { Content = content };
        req.Headers.Add("X-Upload-Key", key ?? "");
        using var resp = await UploadHttp.SendAsync(req);
        string body = await resp.Content.ReadAsStringAsync();
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.Clone();
        }
        catch
        {
            throw new ArgumentException("The receiver gave an unexpected answer (HTTP " + (int)resp.StatusCode +
                "). Check that Upload:ReceiverUrl opens the UploadReceiver.ashx file and that the site allows uploads of this size.");
        }
    }

    // True when the public link answers with 2xx (tries HEAD first, then a tiny GET).
    public static async Task<bool> UrlReachable(string url)
    {
        try
        {
            using var head = new HttpRequestMessage(HttpMethod.Head, url);
            using var r1 = await CheckHttp.SendAsync(head);
            if (r1.IsSuccessStatusCode) return true;

            using var get = new HttpRequestMessage(HttpMethod.Get, url);
            get.Headers.Range = new RangeHeaderValue(0, 0);
            using var r2 = await CheckHttp.SendAsync(get, HttpCompletionOption.ResponseHeadersRead);
            return r2.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }
}