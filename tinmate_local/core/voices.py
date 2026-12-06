"""原音音色方案：每个方案含对话双方两种音色，构建演示课与运行时切换共用。

对话中 A 角使用方案主音色，B 角使用 pair 指定的搭档音色，
这样一段对话有两个母语者交替说话，语气与连读更接近真实交流。
"""

VOICES = [
    {
        "key": "aria", "name": "Aria", "accent": "美音", "gender": "女声",
        "desc": "温暖清晰，吐字饱满，适合入门精听",
        "voice": "en-US-AriaNeural", "pair": "guy",
    },
    {
        "key": "jenny", "name": "Jenny", "accent": "美音", "gender": "女声",
        "desc": "自然口语感，对话像同学日常聊天",
        "voice": "en-US-JennyNeural", "pair": "andrew",
    },
    {
        "key": "guy", "name": "Guy", "accent": "美音", "gender": "男声",
        "desc": "低沉有力，接近播客访谈的语感",
        "voice": "en-US-GuyNeural", "pair": "aria",
    },
    {
        "key": "andrew", "name": "Andrew", "accent": "美音", "gender": "男声",
        "desc": "年轻轻快，语速与停顿最接近真人",
        "voice": "en-US-AndrewNeural", "pair": "jenny",
    },
    {
        "key": "sonia", "name": "Sonia", "accent": "英音", "gender": "女声",
        "desc": "标准英式发音，元音清晰，适合英音入门",
        "voice": "en-GB-SoniaNeural", "pair": "ryan",
    },
    {
        "key": "ryan", "name": "Ryan", "accent": "英音", "gender": "男声",
        "desc": "沉稳播报腔，连读自然，适合进阶精听",
        "voice": "en-GB-RyanNeural", "pair": "sonia",
    },
]

DEFAULT_VOICE = "aria"
VOICE_MAP = {item["key"]: item for item in VOICES}


def is_voice(key: str | None) -> bool:
    return bool(key) and key in VOICE_MAP
