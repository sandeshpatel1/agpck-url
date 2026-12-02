using AgroPackUrlManager.Data;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace AgroPackUrlManager.Pages;

public class AddProductModel : PageModel
{
    // The table new products are added to.
    public string Table => ProductRepository.Tables[0];
}
