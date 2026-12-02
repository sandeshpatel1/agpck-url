using System.Data;
using System.Globalization;
using Microsoft.Data.SqlClient;

namespace AgroPackUrlManager.Data;

public record ProductInfo(string Pk, string Sku, string Name, string Client, string Mrp, string Url);

// A column the add-product page can fill.
public record ColumnDef(string Name, string Label, int MaxLen, bool Required = false, bool IsInt = false);

public record ProductPage(int Total, int WithUrl, int Filtered, int Page, int Pages, int PageSize, List<ProductInfo> Items);

public class ProductRepository
{
    // Whitelist: only this table can ever be queried.
    public static readonly string[] Tables =
    {
        "macNew_agro_Product_master"
    };

    // Columns the add-product page can fill. PK (automatic) and ModifyDate (set on save) are not listed.
    public static readonly ColumnDef[] AddColumns =
    {
        new ColumnDef("SKU_code", "Product code", 50, true),
        new ColumnDef("Product_name", "Product name", 500, true),
        new ColumnDef("IGB", "IGB", 50),
        new ColumnDef("GEB", "GEB", 50),
        new ColumnDef("GTN_code", "GTN code", 50),
        new ColumnDef("GTIN", "GTIN", 50),
        new ColumnDef("AGI_Code", "AGI code", 50),
        new ColumnDef("Serial_code", "Serial code", 50),
        new ColumnDef("Serial_no", "Serial no", 50),
        new ColumnDef("Client_company", "Client company", 50),
        new ColumnDef("batch_code", "Batch code", 50),
        new ColumnDef("mfg_date_code", "Mfg date code", 50),
        new ColumnDef("Exp_date_code", "Exp date code", 50),
        new ColumnDef("Job_No", "Job no", 50),
        new ColumnDef("Product_Sht_Code", "Product short code", 50),
        new ColumnDef("Registration_No", "Registration no", 50),
        new ColumnDef("MRP", "MRP", 50),
        new ColumnDef("ExpiryDays", "Expiry days", 0, false, true),
        new ColumnDef("USP", "USP", 50),
        new ColumnDef("URL", "URL", 500),
        new ColumnDef("URL1", "URL1", 50)
    };

    // Page sizes the grid is allowed to use.
    public static readonly int[] PageSizes = { 10, 25, 50, 100 };

    private const string HasUrlSql = "([URL] IS NOT NULL AND LTRIM(RTRIM([URL])) <> '')";
    private const string NoUrlSql = "([URL] IS NULL OR LTRIM(RTRIM([URL])) = '')";

    private readonly IConfiguration _config;

    public ProductRepository(IConfiguration config)
    {
        _config = config;
    }

    private string ConnStr
    {
        get
        {
            var cs = _config.GetConnectionString("AgroPackDb");
            if (string.IsNullOrWhiteSpace(cs))
                throw new InvalidOperationException("Connection string 'AgroPackDb' is missing in appsettings.json.");
            return cs;
        }
    }

    public static string ResolveTable(string name)
    {
        foreach (var t in Tables)
            if (string.Equals(t, name, StringComparison.Ordinal)) return t;
        throw new ArgumentException("Invalid table selected.");
    }

    private static string Q(string table) => "[dbo].[" + ResolveTable(table) + "]";

    private static string S(IDataRecord r, string col)
    {
        object v = r[col];
        if (v == DBNull.Value) return null;
        string s = Convert.ToString(v, CultureInfo.InvariantCulture).Trim();
        return s.Length == 0 ? null : s;
    }

    private static string EscapeLike(string s) =>
        s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_").Replace("[", "\\[");

    /// <summary>
    /// One page of products for the grid. status: "all", "with" (PDF available) or "missing" (no PDF).
    /// Counts (Total / WithUrl) follow the search text only, so the filter buttons can show their numbers.
    /// </summary>
    public async Task<ProductPage> ListAsync(string table, string term, string status, int page, int pageSize)
    {
        string tbl = Q(table); // validates the table against the whitelist

        term = (term ?? "").Trim();
        if (term.Length > 100) term = term.Substring(0, 100);
        bool hasTerm = term.Length > 0;
        string like = "%" + EscapeLike(term) + "%";

        status = (status ?? "").Trim().ToLowerInvariant();
        if (status != "with" && status != "missing") status = "all";

        if (Array.IndexOf(PageSizes, pageSize) < 0) pageSize = PageSizes[0];
        if (page < 1) page = 1;

        string termWhere = hasTerm ? "[Product_name] LIKE @q ESCAPE '\\'" : null;

        using var con = new SqlConnection(ConnStr);
        await con.OpenAsync();

        // 1) counts for the current search
        int total;
        int withUrl;
        string countSql = "SELECT COUNT(*), SUM(CASE WHEN " + HasUrlSql + " THEN 1 ELSE 0 END) FROM " + tbl +
                          (hasTerm ? " WHERE " + termWhere : "");
        using (var countCmd = new SqlCommand(countSql, con))
        {
            if (hasTerm) countCmd.Parameters.Add(new SqlParameter("@q", SqlDbType.NVarChar, 400) { Value = like });
            using var cr = await countCmd.ExecuteReaderAsync();
            await cr.ReadAsync();
            total = Convert.ToInt32(cr.GetValue(0), CultureInfo.InvariantCulture);
            withUrl = cr.IsDBNull(1) ? 0 : Convert.ToInt32(cr.GetValue(1), CultureInfo.InvariantCulture);
        }

        int filtered = status == "with" ? withUrl : (status == "missing" ? total - withUrl : total);
        int pages = Math.Max(1, (int)Math.Ceiling(filtered / (double)pageSize));
        if (page > pages) page = pages;

        var items = new List<ProductInfo>();
        if (filtered > 0)
        {
            var conds = new List<string>();
            if (hasTerm) conds.Add(termWhere);
            if (status == "with") conds.Add(HasUrlSql);
            else if (status == "missing") conds.Add(NoUrlSql);

            string sql = "SELECT [PK],[SKU_code],[Product_name],[Client_company],[URL] FROM " + tbl +
                         (conds.Count > 0 ? " WHERE " + string.Join(" AND ", conds) : "") +
                         " ORDER BY [Product_name], [PK] OFFSET @off ROWS FETCH NEXT @size ROWS ONLY";

            using var pageCmd = new SqlCommand(sql, con);
            if (hasTerm) pageCmd.Parameters.Add(new SqlParameter("@q", SqlDbType.NVarChar, 400) { Value = like });
            pageCmd.Parameters.Add(new SqlParameter("@off", SqlDbType.Int) { Value = (page - 1) * pageSize });
            pageCmd.Parameters.Add(new SqlParameter("@size", SqlDbType.Int) { Value = pageSize });

            using var pr = await pageCmd.ExecuteReaderAsync();
            while (await pr.ReadAsync())
            {
                items.Add(new ProductInfo(S(pr, "PK"), S(pr, "SKU_code"), S(pr, "Product_name"),
                                          S(pr, "Client_company"), null, S(pr, "URL")));
            }
        }

        return new ProductPage(total, withUrl, filtered, page, pages, pageSize, items);
    }

    public async Task<List<ProductInfo>> SearchAsync(string table, string term)
    {
        var list = new List<ProductInfo>();
        term = (term ?? "").Trim();
        if (term.Length < 2) return list;
        if (term.Length > 100) term = term.Substring(0, 100);

        string sql = "SELECT TOP (15) [PK],[SKU_code],[Product_name],[Client_company] FROM " + Q(table) +
                     " WHERE [Product_name] LIKE @q ESCAPE '\\' ORDER BY [Product_name]";

        using var con = new SqlConnection(ConnStr);
        using var cmd = new SqlCommand(sql, con);
        cmd.Parameters.Add(new SqlParameter("@q", SqlDbType.NVarChar, 400) { Value = "%" + EscapeLike(term) + "%" });
        await con.OpenAsync();
        using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
        {
            list.Add(new ProductInfo(S(r, "PK"), S(r, "SKU_code"), S(r, "Product_name"), S(r, "Client_company"), null, null));
        }
        return list;
    }

    public async Task<ProductInfo> GetByPkAsync(string table, string pk)
    {
        if (string.IsNullOrWhiteSpace(pk)) throw new ArgumentException("Product id is missing.");

        string sql = "SELECT TOP (1) [PK],[SKU_code],[Product_name],[Client_company],[MRP],[URL] FROM " + Q(table) +
                     " WHERE [PK] = @pk";

        using var con = new SqlConnection(ConnStr);
        using var cmd = new SqlCommand(sql, con);
        cmd.Parameters.Add(new SqlParameter("@pk", SqlDbType.NVarChar, 100) { Value = pk.Trim() });
        await con.OpenAsync();
        using var r = await cmd.ExecuteReaderAsync();
        if (!await r.ReadAsync()) return null;
        return new ProductInfo(S(r, "PK"), S(r, "SKU_code"), S(r, "Product_name"), S(r, "Client_company"),
                               S(r, "MRP"), S(r, "URL"));
    }

    /// <summary>
    /// Checks and cleans the values of a new product. Only the product code and the product name are required.
    /// Empty optional values are left out (saved as NULL), except GTIN which is NOT NULL in this table
    /// and is saved as an empty value. Throws ArgumentException with a clear message when something is wrong.
    /// </summary>
    public static List<(ColumnDef Col, string Val)> Prepare(Dictionary<string, string> values)
    {
        var list = new List<(ColumnDef Col, string Val)>();
        foreach (var c in AddColumns)
        {
            string v = "";
            if (values != null && values.TryGetValue(c.Name, out string raw) && raw != null) v = raw.Trim();

            if (v.Length == 0)
            {
                if (c.Required) throw new ArgumentException(c.Label + " is required.");
                if (c.Name != "GTIN") continue; // stays NULL
            }
            else if (c.IsInt)
            {
                if (!int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out int n) || n > 99999)
                    throw new ArgumentException(c.Label + " must be a whole number (0 to 99999).");
            }
            else if (v.Length > c.MaxLen)
            {
                throw new ArgumentException(c.Label + " can be at most " + c.MaxLen + " characters.");
            }

            if (c.Name == "URL" && v.Length > 0)
            {
                bool okScheme = v.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                                v.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
                if (!okScheme || !Uri.TryCreate(v, UriKind.Absolute, out _))
                    throw new ArgumentException("URL must be valid and start with http:// or https://");
            }

            list.Add((c, v));
        }
        return list;
    }

    public async Task<bool> CodeExistsAsync(string table, string code)
    {
        code = (code ?? "").Trim();
        if (code.Length == 0) return false;

        string sql = "SELECT TOP (1) 1 FROM " + Q(table) + " WHERE LTRIM(RTRIM([SKU_code])) = @code";
        using var con = new SqlConnection(ConnStr);
        using var cmd = new SqlCommand(sql, con);
        cmd.Parameters.Add(new SqlParameter("@code", SqlDbType.NVarChar, 50) { Value = code });
        await con.OpenAsync();
        return await cmd.ExecuteScalarAsync() != null;
    }

    /// <summary>
    /// Adds a new product with the given values (see Prepare). PK is NOT NULL: if it is an identity column
    /// SQL Server fills it, otherwise the next number is used. ModifyDate is set to now.
    /// A product code that already exists is rejected.
    /// </summary>
    public async Task<ProductInfo> AddProductAsync(string table, Dictionary<string, string> values)
    {
        string tbl = Q(table); // validates the table against the whitelist
        var fields = Prepare(values);

        var cols = new List<string>();
        var vals = new List<string>();
        var pars = new List<SqlParameter>();
        string sku = null, name = null, client = null, mrp = null, url = null;

        for (int i = 0; i < fields.Count; i++)
        {
            var (c, v) = fields[i];
            string pn = "@v" + i;
            cols.Add("[" + c.Name + "]");
            vals.Add(pn);
            if (c.IsInt)
                pars.Add(new SqlParameter(pn, SqlDbType.Int) { Value = int.Parse(v, CultureInfo.InvariantCulture) });
            else
                pars.Add(new SqlParameter(pn, SqlDbType.NVarChar, c.MaxLen) { Value = v });

            switch (c.Name)
            {
                case "SKU_code": sku = v; break;
                case "Product_name": name = v; break;
                case "Client_company": client = v; break;
                case "MRP": mrp = v; break;
                case "URL": url = v; break;
            }
        }

        string colList = string.Join(",", cols);
        string valList = string.Join(",", vals);

        string sql =
            "SET XACT_ABORT ON; BEGIN TRAN; " +
            "IF EXISTS (SELECT 1 FROM " + tbl + " WITH (UPDLOCK, HOLDLOCK) WHERE LTRIM(RTRIM([SKU_code])) = @code) " +
            "BEGIN ROLLBACK TRAN; SELECT -1; RETURN; END " +
            "DECLARE @pk int; " +
            "IF COLUMNPROPERTY(OBJECT_ID(N'" + tbl + "'), 'PK', 'IsIdentity') = 1 " +
            "BEGIN " +
            "INSERT INTO " + tbl + " (" + colList + ",[ModifyDate]) VALUES (" + valList + ",GETDATE()); " +
            "SET @pk = CAST(SCOPE_IDENTITY() AS int); " +
            "END ELSE BEGIN " +
            "SELECT @pk = ISNULL(MAX([PK]),0) + 1 FROM " + tbl + " WITH (UPDLOCK, HOLDLOCK); " +
            "INSERT INTO " + tbl + " ([PK]," + colList + ",[ModifyDate]) VALUES (@pk," + valList + ",GETDATE()); " +
            "END " +
            "COMMIT TRAN; SELECT @pk;";

        using var con = new SqlConnection(ConnStr);
        using var cmd = new SqlCommand(sql, con);
        cmd.Parameters.Add(new SqlParameter("@code", SqlDbType.NVarChar, 50) { Value = sku });
        foreach (var prm in pars) cmd.Parameters.Add(prm);
        await con.OpenAsync();

        object result = await cmd.ExecuteScalarAsync();
        int pk = Convert.ToInt32(result, CultureInfo.InvariantCulture);
        if (pk == -1)
            throw new ArgumentException("A product with the code \"" + sku + "\" already exists.");

        return new ProductInfo(pk.ToString(CultureInfo.InvariantCulture), sku, name, client, mrp, url);
    }

    /// <summary>
    /// Sets URL (and ModifyDate) for a product. Only updates when the current URL is empty,
    /// so an existing URL is never overwritten by accident.
    /// </summary>
    public async Task<bool> UpdateUrlAsync(string table, string pk, string url)
    {
        if (string.IsNullOrWhiteSpace(pk)) throw new ArgumentException("Product id is missing.");
        url = (url ?? "").Trim();

        bool okScheme = url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                        url.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
        if (!okScheme || !Uri.TryCreate(url, UriKind.Absolute, out _))
            throw new ArgumentException("URL must be valid and start with http:// or https://");

        string sql = "UPDATE " + Q(table) + " SET [URL] = @url, [ModifyDate] = GETDATE() " +
                     "WHERE [PK] = @pk AND ([URL] IS NULL OR LTRIM(RTRIM([URL])) = '')";

        using var con = new SqlConnection(ConnStr);
        using var cmd = new SqlCommand(sql, con);
        cmd.Parameters.Add(new SqlParameter("@url", SqlDbType.NVarChar, -1) { Value = url });
        cmd.Parameters.Add(new SqlParameter("@pk", SqlDbType.NVarChar, 100) { Value = pk.Trim() });
        await con.OpenAsync();
        return await cmd.ExecuteNonQueryAsync() > 0;
    }
}