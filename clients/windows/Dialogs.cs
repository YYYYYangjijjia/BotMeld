using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.ApplicationModel.DataTransfer;

namespace BotMeld;

internal sealed partial class Workbench
{
    private bool dialogOpen;
    private readonly List<string> notes = [];
    private int reading = 16;
    private async Task<bool> Dialog(string title, UIElement body, string? action = null)
    {
        if (dialogOpen) return false;
        dialogOpen = true;
        var dialog = new ContentDialog
        {
            Title = title,
            Content = body,
            CloseButtonText = "关闭",
            PrimaryButtonText = action ?? "",
            RequestedTheme = root.RequestedTheme,
            XamlRoot = root.XamlRoot
        };
        try { return await dialog.ShowAsync() == ContentDialogResult.Primary; }
        finally { dialogOpen = false; }
    }

    private static ComboBox Picker(string label, IEnumerable<string> options, string value) =>
        new() { Header = label, ItemsSource = options.ToList(), SelectedItem = value, HorizontalAlignment = HorizontalAlignment.Stretch };
    private static CheckBox Check(string label, bool value) => new() { Content = label, IsChecked = value };

    private async Task<bool> Configure(Member m, string title, UIElement? extra = null)
    {
        var engine = Picker("引擎", Workspace.Models.Keys, m.Engine);
        var model = Picker("模型 · 示例选项", Workspace.Models[m.Engine], m.Model);
        engine.SelectionChanged += (_, _) =>
        {
            model.ItemsSource = Workspace.Models[(string)engine.SelectedItem]; model.SelectedIndex = 0;
        };
        var controls = Stack();
        if (extra != null) controls.Children.Add(extra);
        controls.Children.Add(engine); controls.Children.Add(model);
        controls.Children.Add(Text("演示模式 · 未读取真实额度或引擎配置。", 12, Muted));
        if (!await Dialog(title, controls, "确认")) return false;
        m.Engine = (string)engine.SelectedItem;
        m.Model = (string)model.SelectedItem;
        return true;
    }

    private async void Model()
    {
        var m = member;
        string before = m.Engine + " · " + m.Model;
        if (!await Configure(m, "切换引擎和模型")) return;
        string after = m.Engine + " · " + m.Model;
        if (after != before) m.Messages.Add(new("模拟交接　" + before + " → " + after));
        Draw();
    }

    private async void Temp()
    {
        var m = new Member("临时对话 " + (data.Chats.Count + 1), "临时对话", "Codex") { Temporary = true };
        if (!await Configure(m, "临时对话")) return;
        data.Chats.Insert(0, m);
        Open(m);
    }
    private async void Create(string kind)
    {
        var name = new TextBox { Header = kind + "名称", MaxLength = 40 };
        var detail = new TextBox { Header = kind == "项目" ? "工作目录" : "职责", MaxLength = 120 };
        var parent = member.Owner ?? member;
        var fields = Stack(name, detail);
        if (kind == "Worker") fields.Children.Add(Text("由 " + parent.Name + " 负责"));
        var m = new Member("", kind, member.Engine);
        if (!await Configure(m, "新建" + kind, fields)) return;
        if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrWhiteSpace(detail.Text))
        {
            await Dialog("未创建", Text("名称和" + detail.Header + "都需要填写。")); return;
        }
        m.Name = name.Text.Trim(); m.Role = detail.Text.Trim();
        if (kind == "项目")
        {
            var p = new Project(m.Name, m.Role);
            data.Projects.Add(p); m.Project = p; m.Name = "Alice"; m.Role = "项目协调"; p.Members.Add(m);
        }
        else if (kind == "助手") data.Assistants.Add(m);
        else
        {
            m.Project = parent.Project;
            m.Project!.Members.Add(m);
            if (kind == "Worker") { m.Owner = parent; m.Pinned = true; }
        }
        Open(m);
    }
    private async void Choose(string title, IEnumerable<Member> candidates)
    {
        var matches = candidates.ToList();
        if (matches.Count == 0) { await Dialog(title, Text("目前没有可打开的对话。")); return; }
        var list = new ListView
        {
            ItemsSource = matches.Select(m =>
            (m.Project?.Name ?? m.Role) + "  /  " + m.Name + "　" + (data.Blocked(m) ? "额度耗尽" : m.State)).ToList(),
            SelectedIndex = 0,
            MaxHeight = 380
        };
        if (await Dialog(title, list, "打开") && list.SelectedIndex >= 0) Open(matches[list.SelectedIndex]);
    }
    private async void Search()
    {
        var input = new TextBox { PlaceholderText = "项目、成员或对话内容" };
        if (!await Dialog("搜索", input, "查找")) return;
        bool Has(string text) => text.Contains(input.Text, StringComparison.OrdinalIgnoreCase);
        Choose("搜索结果", data.All.Where(m => Has(m.Name) || Has(m.Project?.Name ?? "") || m.Messages.Any(x => Has(x.Text))));
    }
    private void Inbox() => Choose("收件箱", data.All.Where(m => data.Needs(m) || data.Blocked(m) || m.Unread)
        .OrderBy(m => m == data.Cleaner ? 0 : m.Asking ? 1 : 2));

    private async void Settings()
    {
        var appearance = Picker("主题", themes, themes[theme]);
        var size = Picker("阅读字号", ["14", "16", "18"], reading.ToString());
        var quota = Picker("额度耗尽时始终通知我", ["等待原引擎恢复", "等我决定"], data.Policy);
        var notify = Check("任务完成时通知", data.Notify);
        var dream = Check("定期整理记忆 · Dreaming", data.Dream);
        var goal = Check("长期目标 · 实验", data.Goal);
        var fallback = Check("自动切换备用引擎 · 实验", data.AutoSwitch);
        var choices = Stack(appearance, size, quota, notify, dream, goal, fallback);
        if (!await Dialog("设置", Scroll(choices), "保存")) return;
        theme = appearance.SelectedIndex;
        reading = int.Parse((string)size.SelectedItem);
        data.Policy = (string)quota.SelectedItem;
        data.Notify = notify.IsChecked == true; data.Dream = dream.IsChecked == true;
        data.Goal = goal.IsChecked == true; data.AutoSwitch = fallback.IsChecked == true;
        Draw();
    }

    private async void Server()
    {
        var connected = Check("模拟在线", data.Online);
        var exhausted = Check("模拟 Codex 额度耗尽", data.Exhausted);
        var list = Stack(Text("Windows · 本地模拟，不会连接主机"), connected, exhausted);
        foreach (var pair in Workspace.Models) list.Children.Add(Text(pair.Key + " · " + string.Join(" / ", pair.Value) + " · " +
            (pair.Key == "Codex" && data.Exhausted ? "额度耗尽" : "额度未知"), 13, Muted));
        if (!await Dialog("服务器与引擎", list, "应用")) return;
        data.Online = connected.IsChecked == true; data.Exhausted = exhausted.IsChecked == true;
        Draw();
    }

    private async void Note()
    {
        string where = (Project?.Name ?? "日常") + " / " + member.Name + " / " + (board < 0 ? "对话" : views[board]);
        var field = new TextBox { Header = where, AcceptsReturn = true, MinHeight = 86, TextWrapping = TextWrapping.Wrap };
        var copy = ActionButton("复制已保存的笔记", () =>
        {
            var package = new DataPackage(); package.SetText(string.Join("\n\n", notes)); Clipboard.SetContent(package);
        });
        var form = Stack(field, Text("保留到退出应用，关闭前请复制。", 12, Muted), copy,
            Text(string.Join("\n\n", notes), 13));
        if (await Dialog("审阅笔记", Scroll(form), "记下") && !string.IsNullOrWhiteSpace(field.Text))
            notes.Add("## " + where + "\n" + field.Text);
    }
}
