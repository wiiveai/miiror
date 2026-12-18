//go:build !linux

package tcpfp

import (
	"io"
	"net"
	"time"
)

func capture(uint16, func([]byte)) (io.Closer, error) { return nil, ErrUnsupported }

func tcpInfoRTT(net.Conn) time.Duration { return 0 }
