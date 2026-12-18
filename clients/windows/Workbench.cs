using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Windows.System;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace BotMeld;

internal sealed partial class Workbench : Window
{
    private readonly Workspace data = new();
    private readonly Grid root = new();
    private readonly UISettings settings = new();
    private Member member;
    private Project? Project => member.Project;
    private int theme, pane, board = -1, band = -1;
    private bool left = true, right = true, mandate;
    private ScrollViewer? flow;
    private double offset;
    private readonly Dictionary<Member, int> identity = [];

    private static readonly string[] themes = ["柔雾纸面 · 浅色", "柔雾纸面 · 暗色", "温润书桌 · 浅色", "温润书桌 · 暗色"];
    private static readonly string[] views = ["任务与依赖", "全队决定", "成员交接", "BOARD.md"];

    public Workbench()
    {
        member = data.Projects[0].Coordinator;
        Title = "BotMeld · Windows 交互原型（模拟数据）";
        Content = root;
        root.SizeChanged += (_, e) =>
        {
            int next = e.NewSize.Width < 760 ? 0 : e.NewSize.Width < 1080 ? 1 : 2;
            if (next == band) return;
            band = next;
            left = next > 0;
            right = next == 2;
            Draw();
        };
        Shortcut(VirtualKey.K, Search);
        Shortcut(VirtualKey.N, Temp);
        Shortcut((VirtualKey)220, ToggleRight);
        Shortcut(VirtualKey.Escape, () =>
        {
            if (board >= 0) CloseBoard();
            else { if (band < 2) right = false; if (band == 0) left = false; Draw(); }
        }, false);
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1440, 900));
    }

    private void Shortcut(VirtualKey key, Action action, bool ctrl = true)
    {
        var item = new Microsoft.UI.Xaml.Input.KeyboardAccelerator { Key = key, Modifiers = ctrl ? VirtualKeyModifiers.Control : VirtualKeyModifiers.None };
        item.Invoked += (_, e) => { e.Handled = true; action(); };
        root.KeyboardAccelerators.Add(item);
    }

    private void Fade(UIElement element)
    {
        if (!settings.AnimationsEnabled) return;
        var animation = new DoubleAnimation { From = 0, To = 1, Duration = new Duration(TimeSpan.FromMilliseconds(220)) };
        Storyboard.SetTarget(animation, element);
        Storyboard.SetTargetProperty(animation, "Opacity");
        var sequence = new Storyboard();
        sequence.Children.Add(animation);
        sequence.Begin();
    }

    private static SolidColorBrush Brush(uint hex) =>
        new(Color.FromArgb(255, (byte)(hex >> 16), (byte)(hex >> 8), (byte)hex));
    private SolidColorBrush Tone(uint mist, uint dark, uint warm, uint night) =>
        Brush(theme switch { 1 => dark, 2 => warm, 3 => night, _ => mist });
    private SolidColorBrush Ink => Tone(0x111622, 0xF1F5FC, 0x1C1915, 0xF4EFE7);
    private SolidColorBrush Muted => Tone(0x5A6373, 0x97A2B4, 0x645C51, 0xACA295);
    private SolidColorBrush Ground => Tone(0xFBFBFC, 0x0C0E12, 0xF1EDE6, 0x0F0D0B);
    private SolidColorBrush Rail => Tone(0xF6F7F9, 0x101217, 0xF6F2EB, 0x14120F);
    private SolidColorBrush Paper => Tone(0xFFFFFF, 0x15181F, 0xFDFCFA, 0x191613);
    private SolidColorBrush Card => Tone(0xFFFFFF, 0x1B1F28, 0xFFFFFF, 0x211D19);
    private SolidColorBrush Soft => Tone(0xF7F8FA, 0x181C24, 0xF8F4EE, 0x1D1A16);
    private SolidColorBrush Accent => Tone(0x1A62D6, 0x68A5FF, 0x9C5A21, 0xDDA04B);
    private SolidColorBrush Amber => Tone(0xA8510B, 0xEFA34A, 0x9C5A21, 0xE5A752);
    private SolidColorBrush Decision => Tone(0xFEF8F0, 0x33281D, 0xFBF5EC, 0x35291D);
    private SolidColorBrush Bubble => Tone(0xE6F0FC, 0x1B314E, 0xEFE6D8, 0x2D251C);
    private TextBlock Text(string value, double size = 14, SolidColorBrush? color = null) =>
        new()
        {
            Text = value,
            FontSize = size,
            Foreground = color ?? Ink,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = size * 1.58,
            VerticalAlignment = VerticalAlignment.Center
        };
    private StackPanel Stack(params UIElement[] items)
    {
        var panel = new StackPanel { Spacing = 10 };
        foreach (var item in items) panel.Children.Add(item);
        return panel;
    }
    private StackPanel Row(params UIElement[] items)
    {
        var panel = Stack(items);
        panel.Orientation = Orientation.Horizontal;
        panel.Spacing = 6;
        return panel;
    }
    private Border Tile(UIElement element, Brush color, double pad = 14, double radius = 20) =>
        new() { Child = element, Background = color, CornerRadius = new(radius), Padding = new(pad) };
    private Button ActionButton(string label, Action action, bool selected = false)
    {
        var b = new Button
        {
            Content = label,
            CornerRadius = new(10),
            Background = selected ? Bubble : BrushesClear(),
            Foreground = selected ? Accent : Ink,
            BorderThickness = new(0),
            Padding = new(9, 6, 9, 6),
            FontSize = 13
        };
        b.Click += (_, _) => action();
        return b;
    }
    private static SolidColorBrush BrushesClear() => new(Microsoft.UI.Colors.Transparent);
    private static Grid Dock(FrameworkElement top, FrameworkElement middle, FrameworkElement bottom)
    {
        var grid = new Grid();
        foreach (var length in new[] { GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto })
            grid.RowDefinitions.Add(new() { Height = length });
        foreach (var el in new[] { top, middle, bottom })
        {
            Grid.SetRow(el, grid.Children.Count); grid.Children.Add(el);
        }
        return grid;
    }
    private static ScrollViewer Scroll(UIElement child) => new() { Content = child, HorizontalScrollMode = ScrollMode.Disabled };
    private Button Person(Member m, bool compact = false)
    {
        if (!identity.ContainsKey(m)) identity[m] = data.All.ToList().IndexOf(m);
        var joy = Tile(Text("••", 10, Brush(0x162630)), Brush(new uint[] { 0x7CA58F, 0xAF93CF, 0xEA8965, 0x76A5F0, 0x51BEAC, 0xDC93AF }[identity[m] % 6]), 0, identity[m] % 2 == 0 ? 10 : 6);
        joy.Width = joy.Height = 20;
        joy.HorizontalAlignment = HorizontalAlignment.Center;
        ((TextBlock)joy.Child).TextAlignment = TextAlignment.Center;
        var label = Text(m.Name, 13); label.MaxWidth = 126; label.MaxLines = 1; label.TextTrimming = TextTrimming.CharacterEllipsis;
        var row = Row(joy, label);
        if (data.Needs(m)) row.Children.Add(Text("●", 11, Amber));
        else if (m.Unread) row.Children.Add(Text("1", 12, Muted));
        else if (!compact && m.Project != null && m.Owner == null) row.Children.Add(Text(m.Role, 12, Muted));
        var b = ActionButton("", () => Open(m), m == member);
        b.Content = row;
        if (!compact && m == member) { b.Background = Card; b.BorderBrush = Ground; b.BorderThickness = new(1); }
        if (!compact) { b.HorizontalAlignment = HorizontalAlignment.Stretch; b.HorizontalContentAlignment = HorizontalAlignment.Left; }
        else b.CornerRadius = new(99);
        return b;
    }
    private void Open(Member next)
    {
        selectedFile = null; member = next; member.Unread = false;
        if (Project != null) Project.Folded = false;
        board = -1; pane = 0; mandate = false; offset = 0;
        left = band > 0; right = band > 1 && !member.Temporary;
        Draw(true);
    }
    private void ToggleRight() { right = !right; if (right && band == 0) left = false; Draw(); }
    private void OpenBoard(int index = 0)
    {
        if (board < 0) offset = flow?.VerticalOffset ?? 0;
        board = index; if (band == 0) left = false; Draw(true);
    }
    private void CloseBoard() { board = -1; Draw(true); }
    private void Draw(bool transition = false)
    {
        if (board < 0 && !transition) offset = flow?.VerticalOffset ?? offset;
        root.Children.Clear();
        root.ColumnDefinitions.Clear();
        root.Background = Paper;
        root.RequestedTheme = theme % 2 == 1 ? ElementTheme.Dark : ElementTheme.Light;
        bool showRight = right && board < 0 && !member.Temporary;
        foreach (var size in new[] { new GridLength(left && band > 0 ? 264 : 0), new GridLength(1, GridUnitType.Star), new GridLength(showRight && band > 1 ? (selectedFile == null ? 330 : 460) : 0) })
            root.ColumnDefinitions.Add(new() { Width = size });
        void Put(FrameworkElement el, int column, double drawer = 0)
        {
            Grid.SetColumn(el, drawer == 0 ? column : 1);
            if (drawer > 0) { el.HorizontalAlignment = column == 0 ? HorizontalAlignment.Left : HorizontalAlignment.Right; el.MaxWidth = drawer; }
            root.Children.Add(el);
        }
        var center = board >= 0 ? Board() : Conversation();
        Put(center, 1);
        if (left) Put(Navigation(), 0, band == 0 ? 264 : 0);
        if (showRight) Put(Panel(), 2, band < 2 ? (selectedFile == null ? 330 : 460) : 0);
        if (transition) Fade(center);
    }

    private Border Navigation()
    {
        var items = Stack(Row(ActionButton("新建对话", Temp), ActionButton("历史", () => Choose("临时对话", data.Chats))),
            ActionButton("收件箱　" + (data.All.Count(data.Needs) + (data.Exhausted ? 1 : 0)), Inbox),
            Row(Text("全局助手", 13, Muted), ActionButton("＋", () => Create("助手"))));
        items.Spacing = 4;
        foreach (var m in data.Assistants)
        {
            items.Children.Add(Person(m));
            var last = Text(m.Messages.LastOrDefault()?.Text ?? m.Role, 12, Muted);
            last.MaxLines = 1; last.TextTrimming = TextTrimming.CharacterEllipsis; last.Margin = new(34, 0, 0, 6);
            items.Children.Add(last);
        }
        items.Children.Add(Row(Text("项目", 13, Muted), ActionButton("＋", () => Create("项目"))));
        foreach (var p in data.Projects)
        {
            string hint = p.Folded && p.Members.Any(data.Needs) ? "  ●" : p.Folded ? "   ›" : "   ⌄";
            var head = ActionButton(p.Name + hint, () => { p.Folded = !p.Folded; Draw(); });
            if (p.Folded && p.Members.Any(data.Needs)) head.Foreground = Amber;
            items.Children.Add(head);
            if (p.Folded) continue;
            foreach (var m in p.Members.Where(m => m.Owner == null))
            {
                items.Children.Add(Person(m));
                foreach (var w in p.Members.Where(w => w.Owner == m && w.Visible))
                {
                    var child = Person(w); child.Margin = new(20, 0, 0, 0); items.Children.Add(child);
                }
            }
            items.Children.Add(ActionButton("项目共享板", () => { if (Project != p) Open(p.Coordinator); OpenBoard(); }));
        }
        return Tile(Dock(Row(Text("BotMeld", 19), ActionButton("搜索", Search), ActionButton("收起", () => { left = false; Draw(); })),
            Scroll(items), Stack(ActionButton(data.Online ? "个人服务器 · 模拟在线" : "服务器 · 离线", Server),
            Row(ActionButton("设置", Settings), ActionButton("审阅笔记", Note)))), Rail, 12, 0);
    }
}
