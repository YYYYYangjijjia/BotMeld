using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace BotMeld;

internal sealed partial class Workbench
{
    private Border Board()
    {
        var p = Project!;
        var tabs = Row(ActionButton("‹ 返回 " + member.Name, CloseBoard));
        for (int i = 0; i < views.Length; i++)
        {
            int index = i;
            tabs.Children.Add(ActionButton(views[i], () => OpenBoard(index), board == index));
        }
        var body = Stack(Text(p.Name + "  /  " + views[board], 18));
        body.MaxWidth = 900;
        body.Margin = new(0, 20, 0, 20);
        switch (board)
        {
            case 0:
                body.Children.Add(ActionButton("＋ 派工", Assign));
                if (data.Approval && data.Cleaner.Project == p) body.Children.Add(ApprovalBar());
                foreach (var task in p.Tasks)
                {
                    var detail = Stack(Text(task.Name, 16), Text("前置依赖 · " + task.Dependency, 13, Muted),
                        Row(Person(task.Owner, true), Text(task.Owner.State, 13, Muted)));
                    body.Children.Add(Tile(detail, Card));
                }
                break;
            case 1:
                if (p.Decisions.Count > 0) body.Children.Add(Mandate(p));
                for (int i = p.Decisions.Count - 2; i >= 0; i--)
                    body.Children.Add(Tile(Text("#" + (i + 1) + " 已替代 · " + p.Decisions[i], 14, Muted), Card));
                if (p.Decisions.Count == 0) body.Children.Add(Text("尚未发布全队决定。"));
                break;
            case 2:
                foreach (var post in p.Posts.AsEnumerable().Reverse()) body.Children.Add(Tile(Text(post), Card));
                if (p.Posts.Count == 0) body.Children.Add(Text("暂无交接记录。"));
                break;
            case 3:
                var source = Text("# " + p.Name + "\n\n## 决定\n" + string.Join("\n", p.Decisions)
                    + "\n\n## 任务\n" + string.Join("\n", p.Tasks.Select(t => t.Name + " · " + t.Owner.Name))
                    + "\n\n## 动态\n" + string.Join("\n", p.Posts));
                source.IsTextSelectionEnabled = true;
                body.Children.Add(Text("只读投影 · 来自本次模拟记录", 12, Muted));
                body.Children.Add(Tile(source, Card));
                break;
        }
        var draft = new TextBox { PlaceholderText = "发消息到共享板…", Text = p.BoardDraft, AcceptsReturn = true, MaxHeight = 110 };
        draft.TextChanged += (_, _) => p.BoardDraft = draft.Text;
        var send = ActionButton("发布消息", () => Post(false));
        var decide = ActionButton("全队决定", () => Post(true), true);
        decide.Foreground = Amber;
        send.IsEnabled = decide.IsEnabled = data.Online;
        var bottom = Stack(draft, Row(send, decide));
        bottom.MaxWidth = 900;
        return Tile(Dock(Horizontal(tabs), Scroll(body), bottom), Ground, 18, 0);
    }

    private async void Post(bool decision)
    {
        var p = Project!;
        if (!data.Online || string.IsNullOrWhiteSpace(p.BoardDraft)) return;
        if (decision)
        {
            if (!await Dialog("发布全队决定 · " + p.Name, Text(p.BoardDraft), "确认")) return;
            p.Decisions.Add(p.BoardDraft);
        }
        else p.Posts.Add("我 · " + p.BoardDraft);
        p.BoardDraft = "";
        OpenBoard(decision ? 1 : 2);
    }

    private async void Assign()
    {
        var p = Project!;
        var name = new TextBox { Header = "任务内容" };
        var assignee = Picker("负责人", p.Members.Select(m => m.Name), p.Coordinator.Name);
        var deps = Picker("前置任务", p.Tasks.Select(t => t.Name).Prepend("无"), "无");
        if (!await Dialog("派工", Stack(name, assignee, deps), "提交") || string.IsNullOrWhiteSpace(name.Text)) return;
        var m = p.Members[assignee.SelectedIndex];
        p.Tasks.Add(new(name.Text, m, (string)deps.SelectedItem));
        p.Posts.Add("我 → " + m.Name + " · " + name.Text);
        m.Messages.Add(new("项目任务 · " + name.Text, true));
        Draw();
    }

    private string? selectedFile;
    private bool raw;
    private Border Preview(Project p)
    {
        var name = selectedFile!;
        var content = p.Files[name];
        var page = Stack(Row(ActionButton("‹ 文件列表", () => { selectedFile = null; Draw(); }),
            ActionButton(raw ? "预览" : "原文", () => { raw = !raw; Draw(); })), Text(name, 16));
        if (!raw && name.EndsWith(".html"))
        {
            var web = new WebView2 { Height = 480 };
            page.Children.Add(web);
            web.Loaded += async (_, _) =>
            {
                try
                {
                    await web.EnsureCoreWebView2Async();
                    if (web.IsLoaded) web.NavigateToString(content);
                }
                catch (Exception)
                {
                    page.Children.Remove(web);
                    page.Children.Add(Text("网页组件不可用，以下为原文。", 13, Muted));
                    page.Children.Add(Text(content));
                }
            };
            web.Unloaded += (_, _) => web.Close();
        }
        else if (!raw && name.EndsWith(".md"))
        {
            foreach (string line in content.Split('\n'))
                page.Children.Add(Text(line.TrimStart('#', ' '), line.StartsWith('#') ? 18 : reading));
        }
        else if (!raw && name.EndsWith(".csv"))
        {
            foreach (string line in content.Split('\n'))
            {
                var cells = Row();
                foreach (var value in line.Split(','))
                {
                    var label = Text(value); label.MinWidth = 90; cells.Children.Add(label);
                }
                page.Children.Add(cells);
            }
        }
        else
        {
            var code = Text(content, reading);
            code.IsTextSelectionEnabled = true;
            code.FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Consolas");
            page.Children.Add(code);
        }
        page.Children.Add(ActionButton("引用到共享板", () => { p.BoardDraft += " " + name; OpenBoard(2); }));
        return Tile(page, Card);
    }
}
