using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace BotMeld;

internal sealed partial class Workbench
{
    private readonly Dictionary<Message, TextBlock> rendered = [];
    private bool follow;
    private int Measure => reading switch { 14 => 650, 18 => 756, _ => 680 };

    private StackPanel SampleStrip()
    {
        var strip = new Grid { ColumnSpacing = 3, Height = 20 };
        for (int i = 0; i < 48; i++)
        {
            strip.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
            var bar = new Border { Background = i < 45 ? Accent : Amber, Opacity = .78, CornerRadius = new(2) };
            Grid.SetColumn(bar, i); strip.Children.Add(bar);
        }
        return Stack(Text("样本完整性", 14), strip, Text("完整  45      待核查  3", 12, Muted));
    }

    private Border Conversation()
    {
        var m = member;
        var p = Project;
        var head = Row(ActionButton("☰", () => { left = !left; if (band == 0) right = false; Draw(); }),
            Text((p == null ? "" : p.Name + "   ›   ") + m.Name, 15), ActionButton(m.Engine + " · " + m.Model + (data.Blocked(m) ? " · 耗尽" : " ⌄"), Model),
            ActionButton(m.Paused ? "恢复" : "暂停", () => { m.Paused = !m.Paused; Draw(); }));
        if (!m.Temporary) head.Children.Add(ActionButton(right ? "收起详情" : "详情", ToggleRight));
        var list = Stack(Text("今天", 12, Muted));
        list.MaxWidth = Measure;
        list.Padding = new(4, 14, 4, 14);
        list.Spacing = 18;

        if (m.Messages.Count == 0) list.Children.Add(Text("给 " + m.Name + " 发送第一条消息。", 14, Muted));
        rendered.Clear();
        bool start = true;
        foreach (var msg in m.Messages)
        {
            if (!msg.Mine && start) list.Children.Add(Row(Person(m, true), Text(m.Role, 12, Muted)));
            start = msg.Mine;
            var text = Text(msg.Text, reading);
            text.IsTextSelectionEnabled = true;
            rendered[msg] = text;
            if (msg.Mine)
            {
                var bubble = Tile(text, Bubble);
                bubble.CornerRadius = new(18, 18, 5, 18);
                bubble.HorizontalAlignment = HorizontalAlignment.Right;
                list.Children.Add(bubble);
            }
            else list.Children.Add(text);
            if (msg.ShowSamples) list.Children.Add(SampleStrip());
            if (!msg.Log) continue;
            var log = new Expander
            {
                Header = "执行记录 · 读取 2 个文件，执行 1 条命令，更新 1 个文件",
                HorizontalAlignment = HorizontalAlignment.Stretch,
                IsExpanded = msg.Open,
                Content = Text("Read   data/sleep.csv\nRead   data/recall.csv\nShell   python compare.py --check\nWrite   reports/samples.csv   +3", 13, Muted)
            };
            log.Expanding += (_, _) => msg.Open = true;
            log.Collapsed += (_, _) => msg.Open = false;
            list.Children.Add(log);
        }
        if (p != null)
        {
            var trail = Row();
            foreach (var person in p.Members) trail.Children.Add(Person(person, true));
            list.Children.Add(Horizontal(trail));
            if (p.Decisions.Count > 0)
            {
                var current = ActionButton("☆  全队决定 #" + p.Decisions.Count + "   " + p.Decisions.Last(), () => OpenBoard(1));
                current.Foreground = Amber;
                list.Children.Add(Horizontal(current));
            }
        }
        var scroll = Scroll(list);
        flow = scroll;
        scroll.Loaded += (_, _) =>
        {
            if (flow != scroll) return;
            scroll.ChangeView(null, follow ? scroll.ScrollableHeight : offset, null, true);
            follow = false;
        };
        var foot = Stack();
        foot.MaxWidth = Measure;
        if (p == data.Cleaner.Project && data.Approval) foot.Children.Add(ApprovalBar());
        if (!data.Online || data.Blocked(m))
            foot.Children.Add(ActionButton(data.Online ? "额度耗尽 · 查看处理方式" : "服务器离线 · 保留草稿", Server, true));
        var input = new TextBox
        {
            Text = m.Draft,
            PlaceholderText = mandate ? "发布到整个项目" : "给 " + m.Name + " 发消息…",
            TextWrapping = TextWrapping.Wrap,
            AcceptsReturn = true,
            MinHeight = 48,
            MaxHeight = 120,
            BorderThickness = new(0),
            Background = Card
        };
        input.TextChanged += (_, _) => m.Draft = input.Text;
        input.FontSize = reading;
        var controls = Row();
        if (p != null) controls.Children.Add(ActionButton("文件", () => { pane = 2; selectedFile = null; right = true; Draw(); }));
        if (p != null)
        {
            var mode = ActionButton(mandate ? "★ 全队决定" : m.Name, () => { mandate = !mandate; Draw(); }, true);
            if (mandate) mode.Foreground = Amber;
            controls.Children.Add(mode);
        }
        if (m.Owner != null) controls.Children.Add(ActionButton(m.Pinned ? "取消置顶" : "置顶", () => { m.Pinned = !m.Pinned; Draw(); }));
        controls.Children.Add(ActionButton("停止", () => { m.Generation++; m.Stopped = true; m.Paused = false; m.Running = false; Draw(); }));
        var send = ActionButton("发送 ↑", Send, true);
        send.IsEnabled = data.Online && !data.Blocked(m);
        send.Foreground = mandate ? Amber : Accent;
        controls.Children.Add(send);
        var compose = Tile(Stack(input, Horizontal(controls)), Card, 10);
        compose.BorderBrush = mandate ? Amber : Ground;
        compose.BorderThickness = new(2);
        foot.Children.Add(compose);
        return Tile(Dock(Horizontal(head), scroll, foot), Paper, 14, 0);
    }

    private static ScrollViewer Horizontal(UIElement el) => new()
    {
        Content = el,
        HorizontalScrollMode = ScrollMode.Enabled,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
        VerticalScrollMode = ScrollMode.Disabled,
        VerticalScrollBarVisibility = ScrollBarVisibility.Disabled
    };

    private Border Mandate(Project p)
    {
        var chips = Row();
        foreach (var m in p.Members) chips.Children.Add(ActionButton(m.Name + " · " + data.Receipt(m), () => Open(m), true));
        return Tile(Stack(ActionButton("★ 全队决定 #" + p.Decisions.Count + "  ·  Windows  ›", () => OpenBoard(1)),
            Text(p.Decisions.Last()), Horizontal(chips)), Decision);
    }

    private async void Send()
    {
        var m = member;
        var text = m.Draft.Trim();
        if (text.Length == 0 || data.Blocked(m) || !data.Online) return;
        if (mandate && m.Project is Project p)
        {
            if (!await Dialog("全队决定 · " + p.Name, Text(text + "\n\n将发送给 " + p.Members.Count + " 位成员。"), "确认发布")) return;
            p.Decisions.Add(text);
            m.Draft = ""; mandate = false; Draw(); return;
        }
        m.Draft = ""; m.Stopped = false;
        bool question = m.Asking;
        m.Asking = false;
        if (question) m.Project!.Posts.Add(m.Name + " 已收到回复 · " + text);
        m.Messages.Add(new(text, true));
        var response = new Message("");
        m.Messages.Add(response);
        var generation = ++m.Generation;
        m.Running = true; follow = true; Draw();
        string[] parts = question ? ["已收到。", "我会把处理意见", "同步给 Bob。"] : ["已收到。", "这是本地模拟回复，", "可以在中途切换成员、暂停或停止。"];
        foreach (var part in parts)
        {
            do
            {
                await Task.Delay(550);
                if (generation != m.Generation) return;
            } while (m.Paused || !data.Online || data.Blocked(m));
            response.Text += part;
            if (member == m && board < 0 && rendered.TryGetValue(response, out var ui)) ui.Text = response.Text;
        }
        m.Running = false;
    }

    private Border ApprovalBar()
    {
        var details = new Expander
        {
            Header = "清洗脚本申请导出样本表 · 详情",
            Content = Text("python clean.py --export\n仅写入 reports/clean.csv，保留原数据。", 13)
        };
        var approve = ActionButton("批准", () => Settle(true), true);
        var reject = ActionButton("退回", () => Settle(false));
        approve.IsEnabled = reject.IsEnabled = data.Online;
        return Tile(Horizontal(Row(details, approve, reject)), Soft, 6, 12);
    }
    private void Settle(bool yes)
    {
        if (!data.Approval || !data.Online) return;
        data.Approval = false;
        var w = data.Cleaner;
        w.Status = yes ? "已完成" : "已退回";
        string result = yes ? "模拟导出完成 · reports/clean.csv" : "申请已退回，未写入文件。";
        if (yes) w.Project!.Files["reports/clean.csv"] = "状态,记录数\n完整,45\n待核对,3";
        w.Messages.Add(new(result));
        w.Project!.Posts.Add(w.Name + " · " + result);
        Draw();
    }

    private Border Panel()
    {
        var m = member;
        var p = Project;
        var header = Row(ActionButton("总览", () => { pane = 0; selectedFile = null; Draw(); }, pane == 0));
        var body = Stack();
        body.Padding = new(0, 12, 0, 0);
        if (p != null)
        {
            header.Children.Add(ActionButton("共享板", () => OpenBoard()));
            header.Children.Add(ActionButton("成员", () => { pane = 3; selectedFile = null; Draw(); }, pane == 3));
            header.Children.Add(ActionButton("文件", () => { pane = 2; selectedFile = null; Draw(); }, pane == 2));
            header.Children.Add(ActionButton("记忆", () => { pane = 1; selectedFile = null; Draw(); }, pane == 1));
        }
        header.Children.Add(ActionButton("关闭", ToggleRight));
        if (p != null && pane == 2 && selectedFile != null && p.Files.ContainsKey(selectedFile))
        {
            body.Children.Add(Preview(p));
        }
        else if (p != null && pane == 3)
        {
            var team = Stack(Text("项目团队", 16), Text(p.Path, 12, Muted));
            foreach (var item in p.Members)
            {
                var line = Row(Person(item, true), Text(data.Blocked(item) ? "受阻" : item.State, 12, Muted));
                if (item.Owner != null) line.Margin = new(15, 0, 0, 0);
                team.Children.Add(line);
            }
            team.Children.Add(Row(ActionButton("＋ Bot", () => Create("Bot")), ActionButton("＋ Worker", () => Create("Worker"))));
            body.Children.Add(Tile(team, Card));
        }
        else if (p != null && pane != 1)
        {
            body.Spacing = 18;
            if (pane == 0)
            {
                var pending = p.Members.Where(data.Needs).ToList();
                body.Children.Add(Text("待处理  " + pending.Count, 15));
                if (!pending.Any()) body.Children.Add(Text("已全部处理。", 13, Muted));
                foreach (var pendingMember in pending)
                {
                    var action = ActionButton("", () => Open(pendingMember));
                    action.Content = Stack(Text(pendingMember.Asking ? "确认缺失样本处理方式" : "批准导出样本表"), Text(pendingMember.Name + "  ·  " + pendingMember.State, 12, Muted));
                    body.Children.Add(action);
                }
            }
            var files = Stack(Row(Text("项目文件", 15), ActionButton("全部  ›", () => { pane = 2; Draw(); })));
            foreach (var file in p.Files.Take(pane == 0 ? 3 : p.Files.Count))
            {
                string name = file.Key;
                var button = ActionButton("", () => { pane = 2; selectedFile = name; raw = false; Draw(); });
                button.Content = Row(Text("▤", 17, Accent), Text(System.IO.Path.GetFileName(name), 14));
                files.Children.Add(button);
            }
            if (p.Files.Count == 0) files.Children.Add(Text("尚无成果", 12, Muted));
            body.Children.Add(files);
            if (pane == 0)
            {
                body.Children.Add(ActionButton("最近动态  ›", () => OpenBoard(2)));
                foreach (var entry in p.Posts.AsEnumerable().Reverse().Take(3)) body.Children.Add(Text(entry, 13, Muted));
            }
        }
        else
        {
            if (p == null) body.Children.Add(Entries("定时任务", m.Routines));
            body.Children.Add(Entries("用户偏好", data.Preferences));
            body.Children.Add(Entries(m.Name + " 的记忆", m.Memories));
            if (p != null) body.Children.Add(Entries("项目记忆", p.Memories));
        }
        return Tile(Dock(Stack(Text(p == null ? m.Name : "项目概览", 16), Horizontal(header)), Scroll(body), Text("本地演示 · 无服务端操作", 12, Muted)), Ground, 12, 0);
    }

    private Border Entries(string title, List<string> values)
    {
        var list = Stack(Text(title));
        foreach (var value in values) list.Children.Add(Text(value, 13, Muted));
        list.Children.Add(ActionButton("＋ 添加", async () =>
        {
            var input = new TextBox { Header = title, PlaceholderText = title == "定时任务" ? "例如，每天 08:30 汇总论文" : "" };
            if (await Dialog(title, input, "保存") && !string.IsNullOrWhiteSpace(input.Text))
            {
                values.Add(input.Text.Trim()); Draw();
            }
        }));
        return Tile(list, Card);
    }
}
