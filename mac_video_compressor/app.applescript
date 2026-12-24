on run
	display dialog "Right-click a video in Finder, then choose Quick Actions > Compress video." buttons {"OK"} default button 1
end run

on open theFiles
	set fileCount to count of theFiles
	set worker to quoted form of POSIX path of (path to resource "compress.sh")
	repeat with i from 1 to fileCount
		set f to POSIX path of item i of theFiles
		set fileName to do shell script "basename " & quoted form of f
		set work to do shell script "mktemp -d"
		set w to quoted form of work
		set progress total steps to 100
		set progress completed steps to 0
		set progress description to "Compressing " & fileName & " (" & i & " of " & fileCount & ")"
		set progress additional description to "Starting…"
		set secs to do shell script "PATH=/opt/homebrew/bin:/usr/local/bin:$PATH ffprobe -v error -show_entries format=duration -of csv=p=0 " & quoted form of f & " | cut -d. -f1 || true"
		set pid to do shell script "/bin/bash " & worker & " " & quoted form of f & " " & w & " >/dev/null 2>&1 & echo $!"
		try
			repeat while (do shell script "kill -0 " & pid & " 2>/dev/null && echo y || echo n") is "y"
				set pct to (do shell script "awk -F= -v d=" & quoted form of secs & " '/^out_time_us=/{t=$2} END{p = d>0 ? int(t/10000/d) : 0; print (p>99 ? 99 : p)}' " & w & "/progress 2>/dev/null || echo 0") as integer
				set progress completed steps to pct
				set progress additional description to (pct as text) & "% done"
				delay 0.5
			end repeat
		on error number -128
			do shell script "kill " & pid & " 2>/dev/null; rm -rf " & w & "; true"
			error number -128
		end try
		set result_ to do shell script "cat " & w & "/result 2>/dev/null || echo 'FAIL stopped unexpectedly'; rm -rf " & w
		if result_ starts with "OK " then
			set progress completed steps to 100
			display notification "Saved " & (text 4 thru -1 of result_) with title "Compress video"
		else
			display alert "Could not compress " & fileName message (text 6 thru -1 of result_)
		end if
	end repeat
end open
