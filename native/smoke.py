import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import time

os.chdir(Path(__file__).resolve().parent)
out = Path("smoke")
out.mkdir(exist_ok=True)
clip = "fixtures/input.mp4"
ffmpeg = ["bin/ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1",
          "-filter_threads", "1", "-filter_complex_threads", "1"]
ffprobe = ["bin/ffprobe", "-v", "error", "-threads", "1", "-of", "json"]


def run(command):
    return subprocess.check_output(command, timeout=30)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def framehash(args):
    data = run(ffmpeg + args + ["-an", "-threads", "1", "-pix_fmt", "yuv420p",
                                "-fps_mode", "passthrough", "-f", "framehash",
                                "-hash", "sha256", "pipe:1"])
    return [line.split(",")[-1].strip() for line in data.decode().splitlines()
            if line and not line.startswith("#")]


def png(args):
    data = run(ffmpeg + args + ["-an", "-frames:v", "1", "-c:v", "png",
                                "-threads", "1", "-f", "image2pipe", "pipe:1"])
    check(data.startswith(b"\x89PNG\r\n\x1a\n"), "No PNG frame")
    return data


check(sha(clip) == "0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451",
      "Wrong input")
times = []
for _ in range(11):
    start = time.perf_counter_ns()
    info = run(ffprobe + ["-show_streams", "-show_format", clip])
    times.append(round((time.perf_counter_ns() - start) / 1e6, 3))
print("Fresh ffprobe processes (filesystem cache uncontrolled), ms:", times)
print("First:", times[0], "next 10 median:", statistics.median(times[1:]))
(out / "input.json").write_bytes(info)
video = json.loads(info)["streams"][0]
check((video["width"], video["height"], video["nb_frames"], video["time_base"],
       video["duration_ts"], video["avg_frame_rate"]) ==
      (960, 540, "150", "1/30000", 150150, "30000/1001"), "Unexpected stream")
print("Input:", sha(clip), video["codec_name"], video["avg_frame_rate"],
      video["time_base"], video["duration"], "s")

frames = json.loads(run(ffprobe + ["-select_streams", "v:0", "-show_frames",
                                   "-show_entries", "frame=key_frame,pts,pict_type",
                                   clip]))["frames"]
keys = [n for n, f in enumerate(frames) if f["key_frame"]]
check(keys == [0, 90], "Unexpected random access points")
check([f["pts"] for f in frames] == [i * 1001 for i in range(150)], "PTS mismatch")
print("Keyframes:", keys)
source = ["-i", clip, "-map", "0:v:0"]
sequential = framehash(source)
check(len(sequential) == 150, "Incomplete sequential decode")
for n in [3, 45, 87, 93, 114, 147]:
    check(n not in keys, "Seek target is a keyframe")
    timestamp = f'{frames[n]["pts"] / 30000:.6f}'
    sought = framehash(["-ss", timestamp] + source + ["-frames:v", "1"])
    check(sought == [sequential[n]] and sequential.count(sought[0]) == 1,
          f"Seek to {n} incorrect or ambiguous")
    print("Seek", n, frames[n]["pict_type"], timestamp, sought[0])

(out / "source.png").write_bytes(png(["-ss", "1.501500"] + source))
graph = ("[0:v:0]split=2[a][b];"
         "[a]trim=start_frame=96:end_frame=141,setpts=PTS-STARTPTS[x];"
         "[b]trim=start_frame=12:end_frame=57,setpts=PTS-STARTPTS[y];"
         "[x][y]concat=n=2:v=1:a=0,scale=640:360,format=yuv420p[v]")
edited = ["-i", clip, "-filter_complex", graph, "-map", "[v]"]
scaled = framehash(source + ["-vf", "scale=640:360,format=yuv420p"])
expected = scaled[96:141] + scaled[12:57]
check(len(expected) == 90 and framehash(edited) == expected, "Edit order mismatch")
preview = png(edited)
check(preview == png(edited), "PNG mismatch")
(out / "preview.png").write_bytes(preview)
print("Verified 90 edited frames, preview PNG:", sha(out / "preview.png"))


def encode(name, options, codec):
    path = str(out / name)
    run(ffmpeg + edited + ["-an", "-threads", "1", "-r", "30000/1001",
                           "-pix_fmt", "yuv420p", "-map_metadata", "-1"] +
        options + ["-movflags", "+faststart", "-y", path])
    stream = json.loads(run(ffprobe + ["-count_frames", "-show_streams", path]))["streams"][0]
    check((stream["codec_name"], stream["nb_read_frames"], stream["width"],
           stream["height"], stream["duration"], stream["avg_frame_rate"]) ==
          (codec, "90", 640, 360, "3.003000", "30000/1001"), "Bad cut")
    return sha(path)


software = ["-c:v", "mpeg4", "-q:v", "3", "-fflags", "+bitexact", "-flags:v", "+bitexact"]
digest = encode("cut.mp4", software, "mpeg4")
check(digest == encode("repeat.mp4", software, "mpeg4"), "MPEG-4 MP4 mismatch")
print("Two byte-identical MPEG-4 Part 2 MP4s:", digest)
print("VideoToolbox H.264 MP4:", encode("preview.mp4", ["-c:v", "h264_videotoolbox",
                                                        "-b:v", "2200k"], "h264"))
