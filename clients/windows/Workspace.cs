namespace BotMeld;

// Session data for the local Windows prototype. No engine or file operations.
internal sealed class Member(string name, string role, string engine, Project? project = null, Member? owner = null)
{
    public string Name = name, Role = role, Engine = engine, Draft = "", Status = "空闲";
    public string Model = Workspace.Models[engine][0];
    public Project? Project = project;
    public Member? Owner = owner;
    public bool Pinned, Asking, Paused, Stopped, Unread, Temporary, Running;
    public int Generation;
    public List<string> Memories = [], Routines = [];
    public List<Message> Messages = [];
    public bool Visible => Owner == null || Asking || Pinned;
    public string State => Paused ? "已暂停" : Stopped ? "已停止" : Asking ? "待回复" : Running ? "执行中" : Status;
}

internal sealed class Message(string text, bool mine = false, bool log = false)
{
    public string Text = text;
    public bool Mine = mine, Log = log, Open, ShowSamples;
}

internal sealed class Project(string name, string path)
{
    public string Name = name, Path = path;
    public List<Member> Members = [];
    public List<string> Decisions = [], Posts = [], Memories = [];
    public Dictionary<string, string> Files = [];
    public List<Job> Tasks = [];
    public bool Folded;
    public string BoardDraft = "";
    public Member Coordinator => Members[0];

    public Member Add(string name, string role, string engine, Member? owner = null)
    {
        var member = new Member(name, role, engine, this, owner);
        Members.Add(member);
        return member;
    }
}

internal record Job(string Name, Member Owner, string Dependency);

internal sealed class Workspace
{
    public static readonly Dictionary<string, string[]> Models = new()
    {
        ["Claude Code"] = ["Sonnet", "Opus"],
        ["Codex"] = ["GPT · 默认", "GPT · 快速"],
        ["Antigravity"] = ["Gemini Pro", "Gemini Flash"]
    };
    public List<Project> Projects = [];
    public List<Member> Assistants = [], Chats = [];
    public List<string> Preferences = ["用中文回复，结论放在前面。"];
    public readonly Member Cleaner;
    public bool Approval = true, Online = true, Exhausted, Notify = true, Dream = true, AutoSwitch, Goal;
    public string Policy = "等待原引擎恢复";
    public IEnumerable<Member> All => Assistants.Concat(Chats).Concat(Projects.SelectMany(p => p.Members));
    public bool Blocked(Member m) => Exhausted && m.Engine == "Codex";
    public bool Needs(Member m) => m.Asking || (m == Cleaner && Approval);
    public string Receipt(Member m) => Blocked(m) ? "受阻" : Needs(m) || m.Paused || m.Stopped ? "待处理" : "已采用";

    public Workspace()
    {
        var paper = new Member("论文助手", "科研简报", "Antigravity") { Unread = true };
        paper.Messages.Add(new("今天有 3 篇论文值得读。其中两篇研究睡眠分期，一篇讨论缺失值。"));
        paper.Routines.Add("每天 08:30 · 科研论文晨报");
        var finance = new Member("财经助手", "市场日历", "Codex");
        finance.Messages.Add(new("本周财报日历已更新。"));
        finance.Routines.Add("每周一 08:00 · 汇总财报日历");
        Assistants.AddRange([paper, finance]);

        var p = new Project("睡眠与记忆", "research/sleep");
        Projects.Add(p);
        var alice = p.Add("Alice", "项目协调", "Claude Code");
        var bob = p.Add("Bob", "数据分析", "Codex");
        Cleaner = p.Add("清洗脚本", "Worker", "Codex", bob);
        var check = p.Add("样本核查", "Worker", "Codex", bob);
        var clara = p.Add("Clara", "文献综述", "Antigravity");
        Cleaner.Pinned = true;
        Cleaner.Status = "待审批";
        check.Asking = true;
        alice.Messages.AddRange([
            new("昨晚的数据跑完了吗？先告诉我异常样本对结论有多大影响。",true),
            new("初步分析跑完了。45 份完整记录显示，睡眠时长和回忆得分呈弱正相关。",log:true),
            new("还有 3 份缺少睡眠时长。Bob 已找到对应的原始记录，正在核对原因。"){ShowSamples=true},
            new("我建议保留原始数据，把这 3 份单独列出。等补录后再跑一次，比较两次的结果，才能判断它们对结论的影响。")]);
        bob.Messages.Add(new("我把异常记录交给了样本核查，请确认处理方式。"));
        Cleaner.Messages.Add(new("我已检查字段和重复编号，正在等待导出许可。"));
        check.Messages.Add(new("S07、S19、S32 缺少睡眠时长。先单独列出，还是等补录后一起分析？"));
        clara.Messages.Add(new("我已提交综述。建议区分设备测量和自我报告。"));
        p.Decisions.Add("只分析已核实的睡眠记录，保留原始数据。");
        p.Posts.AddRange(["Clara · 已提交 reports/review.md", "Bob · 已交给样本核查复核"]);
        p.Tasks.AddRange([new("导出清洗样本表", Cleaner, "无"), new("核对缺失记录", check, "无"), new("复核分析结论", bob, "导出样本表、核对记录")]);
        p.Files["reports/review.md"] = "# 文献综述\nClara · v2\n建议分组分析测量方式，单独报告缺失比例。";
        p.Files["reports/samples.csv"] = "编号,原因\nS07,缺失\nS19,缺失\nS32,缺失";
        p.Files["reports/summary.html"] = "<meta charset=utf-8><style>body{font:16px/1.75 system-ui;margin:25px;color:rgb(21,60,73)}</style><h2>睡眠实验周报</h2><p>完整样本 45 / 48</p><meter min=0 max=48 value=45></meter><details><summary>核查记录</summary>S07、S19 和 S32 缺少睡眠时长。</details>";
        p.Files["src/compare.py"] = "def complete(rows):\n    return [r for r in rows if r.sleep is not None]";
        p.Files["changes/clean.diff"] = "- export(records)\n+ export(complete(records))";
        var dev = new Project("BotMeld 开发", "projects/BotMeld") { Folded = true };
        dev.Add("Lin", "项目协调", "Codex");
        Projects.Add(dev);
    }
}
